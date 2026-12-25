// The map of a project (AIsle, https://aisle.abstractobjective.dev): the project's goal in the middle, then its plan's
// domains and jobs, then its files, with what each file is for, and the code that no job explains.
//
//   node map.mjs                  in the project's folder (or one inside it): makes the map
//   node map.mjs --dir <folder>   the same for a project in another folder
//   node map.mjs --help           what it does, in a few lines
//
// It reads the project's aisle/ folder and decisions/DECISIONS.md, the files git tracks, and git's history. It writes only
// in the project's .aisle-map/ folder, which it makes: graph.json (AIsle's plan page draws it, under "Project map"),
// MAP_REPORT.md (the same in words) and a .gitignore that keeps the folder out of every commit. It contacts nothing, asks
// no AI, and changes no file of yours.
//
// HOW TO READ THIS FILE. The short part before the line "from engine/aisle/help.mjs" is everything that touches your
// computer: it starts git, reads files and writes those three. The long part after that line is text in and data out: it
// uses none of the imports below.
//
// This file is made, not written: tools/plugin-map.mjs in AIsle's own repository puts it together from the source files
// named at the head of each part, word for word with their comments, leaving out what the map never uses. So a comment may
// name a file, a job (as pl9) or a decision (as D192) of that repository. To change this file, change those and make it
// again; a test there fails while the two differ.

import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ================ from tools/plan-load.mjs
// Where a project keeps its plan, and the plan read together with its archive.

export const PLAN_FILE = 'aisle/PLAN.md';
export const DONE_FILE = 'aisle/PLAN-DONE.md';

/** The archive's path beside a plan's: aisle/PLAN.md → aisle/PLAN-DONE.md (any "<name>.md" → "<name>-DONE.md"). */
export const doneFileOf = (file) => String(file).replace(/(\.md)?$/i, '-DONE.md');

/**
 * A reader of paths (`read(path)` → its text, or null/undefined when there is none) → { text, plan, done, file,
 * doneFile, found }: `text` the plan joined with its archive, `plan` and `done` each file's own text ('' when missing).
 * With no plan, found is false and text ''. → null when `read` gives null for the plan and `orNull` is set.
 */
export function planFrom(read, file = PLAN_FILE, { orNull = false } = {}) {
  const doneFile = doneFileOf(file);
  const plan = read(file);
  if ((plan === null || plan === undefined) && orNull) return null;
  const done = plan === null || plan === undefined ? '' : read(doneFile) ?? '';
  const p = String(plan ?? '');
  return { text: joinPlan(p, done), plan: p, done: String(done), file, doneFile, found: plan !== null && plan !== undefined };
}

// ================ from tools/plan-shrink.mjs
// Words that AIsle's own repository moves off a finished job's line into a file beside the plan, read back.
// A project without such files has nothing here to read.

export const PROOF_DIR = 'research/plan-proof';
export const NOTES_DIR = 'research/plan-notes';

// The fields parsePlan reads with no colon ("agent pc3"), as the line writes them.
const NO_COLON = /^(owner|agent|status|priority|dept)$/i;

// The names of the stub section's own items, which a moved field never takes.
const OWN_NAMES = /^(title|whole title|words)$/i;

/** A moved item → the field as the line wrote it (a title and words as they are). */
const fieldText = (it) => (OWN_NAMES.test(it.what) ? it.text : NO_COLON.test(it.what) ? `${it.what} ${it.text}` : `${it.what}: ${it.text}`);

/** The line each section fileText writes starts with ("..., moved by tools/plan-shrink.mjs:", "Moved by ... line:"). */
const MOVED_HEAD = /moved by tools\/plan-shrink\.mjs\b.*:\s*$/i;

/** Job pl8: the head of a stub's section, "Moved by tools/plan-shrink.mjs to the line's stub (job pl8, <day>), ...:". */
const STUB_HEAD = /moved by tools\/plan-shrink\.mjs to the line's stub\b.*:\s*$/i;

/** Job nb2: a stub's section written while its job was closed without being done, "... stub (job nb2, <day>; the job was closed), ...:". */
const CLOSED_WORDS = 'the job was closed';
const CLOSED_HEAD = new RegExp(`moved by tools\\/plan-shrink\\.mjs to the line's stub \\([^)]*; ${CLOSED_WORDS}\\).*:\\s*$`, 'i');

/**
 * Job pl8b: the line the CLI adds to a proof file after the run that put its newest stub section's words back on the
 * reopened line (backMark): that section has come back once, so a field a person takes off the line after it stays off.
 * A later stub cut (the job done again) writes a section with no mark, which its next reopen puts back.
 */
const BACK_MARK = /^put back on the job's line by tools\/plan-shrink\.mjs\b/i;

/**
 * A proof file's text → [{ what, text, stub, closed, section, back }]: the items fileText wrote in its sections ("- <what>:
 * <text>"), in the order written, each with its section's number (0 first), whether that is a stub's (STUB_HEAD), whether
 * the job was closed then (CLOSED_HEAD, job nb2), and whether a BACK_MARK after it says that stub section came back (job
 * pl8b). Nothing else is read: not the headers (which name tools/plan-shrink.mjs), not a list written by hand.
 */
function sectionItems(text) {
  const out = [];
  const back = new Set();
  let inside = false, listed = false, stub = false, closed = false, section = -1, lastStub = -1;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const l = raw.trimEnd();
    if (!l.startsWith('- ') && MOVED_HEAD.test(l)) { inside = true; listed = false; stub = STUB_HEAD.test(l); closed = CLOSED_HEAD.test(l); section++; if (stub) lastStub = section; continue; }
    if (!l.startsWith('- ') && BACK_MARK.test(l)) { if (lastStub >= 0) back.add(lastStub); inside = false; continue; }
    if (!inside || (!l && !listed)) continue;
    if (!l.startsWith('- ')) { inside = false; continue; }
    listed = true;
    const m = /^- ([^:]+): (.*)$/.exec(l);
    if (m) out.push({ what: m[1], text: m[2].trim(), stub, closed, section });
  }
  for (const it of out) it.back = back.has(it.section);
  return out;
}

/**
 * What the stub cuts took off the line, as it stood (job pl8): the items of the newest stub section. Job pl8b, round 2
 * (rv2's medium 4): and of every stub section before it that has not come back yet, joined what by what (title, owns,
 * agent, links, evidence...), the newest section's items of each kind winning. A job reopened and done again before
 * plan-shrink ran gets a second stub section holding only its new evidence; read alone, its next reopen brought back no
 * title, owns, agent or links, and the first section never came back. A section a BACK_MARK follows came back, and so
 * did every section before it: the join starts after it, so only its newest section can be marked (`back`).
 * Job pl9d (rv3's low 4): and a section a later stub section holds words of (an item of the same name and words, but its
 * evidence and held, which never come back) came back too, mark or none: those words were on the line when the job was
 * cut again. So a run that put a section back and stopped before its mark, a field then taken off and the job done again
 * before any rerun (the run marks only open jobs), never brings that field back on the next reopen (stubs5: the owns did).
 * Job nb2: a closed job's section gives its evidence and held back too, so those say it came back as its other words do.
 */
const stubItems = (items) => {
  const stubs = items.filter((x) => x.stub);
  if (!stubs.length) return [];
  const newest = stubs.at(-1);
  let from = -1;
  for (const x of stubs) if (x.back && x.section < newest.section) from = Math.max(from, x.section);
  const kept = (x) => x.closed || !PAST.includes(x.what);
  const last = new Map();   // an item's name and words → the newest stub section holding it
  for (const x of stubs) last.set(`${x.what}\n${x.text}`, x.section);
  for (const x of stubs) if (kept(x) && last.get(`${x.what}\n${x.text}`) > x.section) from = Math.max(from, x.section);
  const group = stubs.filter((x) => x.section > from);
  const latest = new Map();
  for (const x of group) latest.set(x.what, x.section);
  return group.filter((x) => latest.get(x.what) === x.section);
};

/** The items of a done job's stub that never come back: nothing holds a done job, and what proved it is history. */
const PAST = ['held', 'evidence'];

/**
 * A proof file's text → { checks: [text], evidence: [text] }: the checks and the evidence items (D176's cuts A and B)
 * that fileText wrote in its sections, each as it stood on the plan line, in the order written. Nothing else is read:
 * not the headers (which name tools/plan-shrink.mjs), not D163's title, seen or Done when, not a list written by hand.
 * tools/aisle-map.mjs passes these to the code map, which reads them by the line's rules. Job pl8: with `line` too when
 * the file holds one: the other items of its newest stub section, each as the line wrote it (its title, "agent pc3",
 * "owns: tools/x.mjs", "links: D81", "Done when: ..."), and the newest "whole title" an open title past 200 left in a
 * notes file, so the map reads the words that stood on the line before the cut, and only those.
 */
export function movedItems(text) {
  const out = { checks: [], evidence: [] };
  const items = sectionItems(text);
  for (const it of items) if (it.what === 'checks' || it.what === 'evidence') out[it.what].push(it.text);
  const line = stubItems(items).filter((it) => it.what !== 'checks' && it.what !== 'evidence').map(fieldText);
  const whole = items.findLast((it) => it.what === 'whole title');
  if (whole) line.push(whole.text);
  if (line.length) out.line = line;
  return out;
}

// ================ from tools/aisle-map.mjs
// What is read from git and from the project's files, and the two files that are written.

// The files the map is built from: read whatever their size, never held to MAX_READ_BYTES.
const SPECIAL = ['aisle/GOAL.md', PLAN_FILE, 'decisions/DECISIONS.md'];

// Job pl9 (D192): the plan's archive, aisle/PLAN-DONE.md, read with them and joined to the plan (tools/plan-load.mjs).
const ARCHIVE = [DONE_FILE];

// Files bigger than this are listed but not read: a bundle or a generated file says nothing about its job. Each
// report and --explain answer says how many were not read, and the biggest (job rea2, D190's T4).
export const MAX_READ_BYTES = 1024 * 1024;

// The newest commits that are read. A project with more (AO has 6,000) gets its map without the older ones, which tie no
// file to a job as a rule, being older than its plan; makeMap says so (`older`). Job mm2.
export const MOST_COMMITS = 20_000;

// Folders whose code is not this project's own, listed but not read: one path prefix per line, "#" starts a note.
// AO's own use: a measure's seed repos, whose tests import files that exist only once a run has solved the task
// (job kg0, research/d126-keep-going/measure/tasks/).
export const MAP_IGNORE = '.aisle-map-ignore';

/** The prefixes a .aisle-map-ignore text lists, each ending in "/". */
export const ignorePrefixes = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.replace(/#.*/, '').trim())
  .filter(Boolean).map((l) => l.replace(/^\.?\//, '').replace(/\/*$/, '/'));

// Git is only read, about the folder given and no other (a git hook leaves GIT_DIR set), in English, so its words can be
// told apart. What would let it start another program or reach a network is off: a watcher that a folder's own config
// names (core.fsmonitor), and the fetch of an object that a partial copy lacks (GIT_NO_LAZY_FETCH, and for a git older than
// that, no protocol is allowed, whatever the folder's config says). It is started from node's own folder: Windows looks for a
// program in the folder one stands in first, and there a project could keep a git.exe of its own.
const GIT_REDIRECTS = /^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|CONFIG|CONFIG_PARAMETERS|CONFIG_COUNT|CONFIG_KEY_\d+|CONFIG_VALUE_\d+|PREFIX|(LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)$/;
const gitEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !GIT_REDIRECTS.test(k.toUpperCase()))),
  GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C',
});
const GIT_FROM = dirname(process.execPath);
const gitArgs = (root) => ['-C', resolve(root), '-c', 'core.quotePath=off', '-c', 'core.fsmonitor=false'];
export const gitIn = (root) => (args, input) => execFileSync('git', [...gitArgs(root), ...args], {
  encoding: input === undefined ? 'utf8' : 'buffer', maxBuffer: 512 * 1024 * 1024, input, stdio: ['pipe', 'pipe', 'pipe'], cwd: GIT_FROM, env: gitEnv(), windowsHide: true,
});

/**
 * Which of `paths` git ignores, by its rules alone (--no-index), there or not: → Set. One git for all of them: one for
 * each took 74 ms, so a project with 1,000 imports that name no file waited over a minute (job mm2). A path that git
 * will not be asked about (one inside a submodule or behind a link) stops it, so the list is then asked in halves, at
 * most ASKS times; what is not answered counts as not ignored.
 */
const ASKS = 40;
export function ignoredIn(root, paths) {
  const yes = new Set();
  let asks = 0;
  const ask = (list) => {
    if (!list.length || ++asks > ASKS) return;
    const r = spawnSync('git', [...gitArgs(root), 'check-ignore', '--no-index', '--stdin', '-z'], {
      input: `${list.join('\0')}\0`, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, cwd: GIT_FROM, env: gitEnv(), windowsHide: true,
    });
    if (r.status === 0 || r.status === 1) { for (const p of r.stdout.split('\0')) if (p) yes.add(p); return; }
    if (list.length === 1) return;
    const half = list.length >> 1;
    ask(list.slice(0, half));
    ask(list.slice(half));
  };
  ask([...new Set(paths)]);
  return yes;
}

/**
 * Every commit `rev` reaches, newest first: { hash, parents, subject, trailers, jobs, files }. Merges list no files.
 * `trailers`: the AIsle-Job ids git reads as trailers; `jobs`: the ids of every "AIsle-Job:" line of the message,
 * a trailer or a body line (the brain's decision 6, job s14: git missed 8 of the 9 there were by 2026-10-28, each a
 * blank line above "Co-Authored-By:"). `rev` may be "--all", for every ref. `inside`: the project is a folder inside a
 * bigger repo (git runs in it): only the commits that touched the folder, with their paths from it. `most`: the newest
 * so many, 0 for all.
 */
export function readHistory(git, rev = 'HEAD', { files = true, inside = false, most = 0 } = {}) {
  // Each commit: \x01 the head line, \x02 its whole message, \x03, then (with --name-only) its files. -O/dev/null: in git's
  // own order, whatever order a person has set for their diffs (diff.orderFile; git stops when that file is not there).
  const out = git(['-c', 'log.showRoot=true', 'log', '--encoding=UTF-8', '--no-color', '--no-show-signature', '--no-renames', ...(files ? ['--name-only', '-O/dev/null'] : []),
    ...(most ? ['-n', String(most)] : []), ...(inside ? ['--relative'] : []), '--format=%x01%H%x09%P%x09%(trailers:key=AIsle-Job,valueonly=true,separator=%x2C)%x09%s%x02%B%x03', rev, ...(inside ? ['--', '.'] : [])]);
  const commits = [];
  for (const rec of out.split('\x01')) {
    const a = rec.indexOf('\x02'), b = rec.indexOf('\x03', a + 1);
    if (a < 0 || b < 0) continue;
    const [hash, parents, trailers, ...subject] = rec.slice(0, a).split('\t');
    const tr = trailers ? trailers.split(',').map((s) => s.trim()).filter(Boolean) : [];
    commits.push({
      hash, parents: parents ? parents.split(' ') : [], subject: subject.join('\t'), trailers: tr,
      jobs: [...new Set([...jobLines(rec.slice(a + 1, b)), ...tr])],
      files: rec.slice(b + 1).split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim()),
    });
  }
  return commits;
}

/** The texts of `paths` as they stand at `rev`, read in one `git cat-file --batch`. */
function readAt(git, rev, paths) {
  const texts = new Map();
  if (!paths.length) return texts;
  const buf = git(['cat-file', '--batch'], Buffer.from(paths.map((p) => `${rev}:${p}`).join('\n') + '\n'));
  let pos = 0;
  for (const p of paths) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const head = buf.toString('utf8', pos, nl);
    pos = nl + 1;
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(head);
    if (!m) continue;           // "<rev>:<path> missing"
    const size = Number(m[2]);
    if (m[1] === 'blob') texts.set(p, buf.toString('utf8', pos, pos + size));
    pos += size + 1;
  }
  return texts;
}

/**
 * Where AO's site serves a repo file under another name, read from site/build.mjs's literal copies
 * (`copyFile(join(ROOT, 'islands', 'aisle.js'), join(DIST, 'aisle', 'island.js'))`, ROOT being site/): the
 * browser imports `/aisle/theme.js` and `./brand-icons.mjs` resolve through it. → [{ url, path }].
 */
export function servedPaths(buildText) {
  const out = [];
  const lit = (s) => [...s.matchAll(/'([^']*)'/g)].map((m) => m[1]);
  const re = /copyFile\(\s*join\(\s*ROOT((?:\s*,\s*'[^']*')+)\s*\)\s*,\s*join\(\s*DIST((?:\s*,\s*'[^']*')+)\s*\)\s*\)/g;
  for (const m of String(buildText ?? '').matchAll(re)) {
    const from = ['site', ...lit(m[1])], parts = [];
    for (const p of from) { if (p === '..') parts.pop(); else if (p && p !== '.') parts.push(p); }
    out.push({ url: `/${lit(m[2]).join('/')}`, path: parts.join('/') });
  }
  return out;
}

/** A job's proof file, research/plan-proof/<id>.md → its id, or null for any other path. */
const proofId = (p) => (p.startsWith(`${PROOF_DIR}/`) && /^[^/]+\.md$/.test(p.slice(PROOF_DIR.length + 1)) ? p.slice(PROOF_DIR.length + 1, -3) : null);

/** Job pl8: a job's notes file, research/plan-notes/<id>.md → its id, or null for any other path. */
const notesId = (p) => (p.startsWith(`${NOTES_DIR}/`) && /^[^/]+\.md$/.test(p.slice(NOTES_DIR.length + 1)) ? p.slice(NOTES_DIR.length + 1, -3) : null);

/**
 * buildMap's proofItems: what tools/plan-shrink.mjs moved off the plan's lines, read with movedItems from `paths` (the
 * repo's files) through `readText` (path → its text, or undefined). → { <id>: { checks, evidence } }. D176, job pl3: a
 * done job's checks and its commit, file, log and live evidence, from research/plan-proof/<id>.md; only those items,
 * never the whole file, whose header names tools/plan-shrink.mjs. Job pl8: the words the stub cut moved (the newest stub
 * section) and an open title's words past 200 (research/plan-notes/<id>.md) go beside the checks, as words the map
 * reads for the paths and decisions they name, so the map ties and cites what it did while they stood on the line.
 */
export function movedFrom(paths, readText) {
  const out = {};
  for (const p of paths) {
    const id = proofId(p) ?? notesId(p);
    const t = id && readText(p);
    if (typeof t !== 'string') continue;
    const items = movedItems(t);
    const words = [...items.checks, ...(items.line || [])];
    if (!words.length && !items.evidence.length) continue;
    const was = out[id] || { checks: [], evidence: [] };
    out[id] = { checks: [...was.checks, ...words], evidence: [...was.evidence, ...items.evidence] };
  }
  return out;
}

/**
 * The commit that added the plan: the oldest of `commits` (newest first) that touched aisle/PLAN.md, '' when none did.
 * D117: a commit older than it ties nothing by its words, since the plan's job ids did not exist yet: "plan v2.1" is not
 * about a job v2. Of AO's own 476 ties by words it cuts 1; in another project all 43 were such words, and wrong.
 */
export const planCommit = (commits) => commits.findLast((c) => c.files.includes(PLAN_FILE))?.hash ?? '';

/**
 * What stands at a path under `root`: → (path) → its lstat, or null when nothing does, or when a folder on the way to it is a
 * link. What a link leads to may lie outside the project (a cloned one can carry aisle/GOAL.md as a link to a file of keys),
 * so it is never read: neither here nor by isFile() of what this gives. Nor is a path with ".." in it: a git folder that somebody
 * else made can list "../another-project/keys.js" as a file of this one.
 */
export function standing(root) {
  const folders = new Map([['', true]]);
  const isFolder = (d) => {
    if (!folders.has(d)) {
      let yes = false;
      try { yes = isFolder(folderOf(d)) && lstatSync(join(root, d)).isDirectory(); } catch { /* not there */ }
      folders.set(d, yes);
    }
    return folders.get(d);
  };
  const folderOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const leaves = (p) => p.split(/[\\/]/).includes('..');
  return (p) => { try { return !leaves(p) && isFolder(folderOf(p)) ? lstatSync(join(root, p)) : null; } catch { return null; } };
}

/**
 * Everything the pure builder needs, read from git and the files under `root`: the inputs of buildMap. `shallow`: this copy
 * holds only its newest commits, so its oldest one lists every file, and none of them says what that commit was about.
 * `apart`, for who tells a person of the map: the tracked paths that are no file of the project's own, { links, modules }.
 */
export function collect({ root, at = null, untracked = false, python = true, shallow = false } = {}) {
  const readable = (f) => (isScannable(f.path) || (python && isPython(f.path))) && f.bytes <= MAX_READ_BYTES;
  const git = gitIn(root);
  const head = git(['rev-parse', at || 'HEAD']).trim();
  const files = [];
  const apart = { links: [], modules: [] };
  let readText;
  if (at) {
    // The tree at a commit, with sizes: "<mode> <type> <sha> <size>\t<path>", NUL-separated.
    for (const rec of git(['ls-tree', '-r', '-l', '-z', head]).split('\0')) {
      const tab = rec.indexOf('\t');
      if (tab < 0) continue;
      const meta = rec.slice(0, tab).trim().split(/\s+/);
      if (meta[1] !== 'blob') continue;
      files.push({ path: rec.slice(tab + 1), bytes: Number(meta[3]) || 0 });
    }
    const want = files.filter((f) => readable(f) || SPECIAL.includes(f.path) || ARCHIVE.includes(f.path) || f.path === MAP_IGNORE || proofId(f.path) || notesId(f.path)).map((f) => f.path);
    const texts = readAt(git, head, want);
    readText = (p) => texts.get(p);
  } else {
    const listed = git(['ls-files', '-z', '--cached', ...(untracked ? ['--others', '--exclude-standard'] : [])]).split('\0').filter(Boolean);
    const stat = standing(root);
    const known = new Set();
    for (const p of [...new Set(listed)]) {
      const st = stat(p);
      if (!st) continue;                                   // deleted in the working tree
      if (!st.isFile()) { (st.isDirectory() ? apart.modules : apart.links).push(p); continue; }        // a submodule, or a link
      files.push({ path: p, bytes: st.size });
      known.add(p);
    }
    readText = (p) => { try { return known.has(p) || stat(p)?.isFile() ? readFileSync(join(root, p), 'utf8') : undefined; } catch { return undefined; } };
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const skip = ignorePrefixes(readText(MAP_IGNORE));
  const own = (f) => !skip.some((p) => f.path.startsWith(p));
  // A file of a kind the scanner reads gets its text, or says why it was listed but not read (`skipped`, job rea2).
  for (const f of files) {
    if (!(isScannable(f.path) || (python && isPython(f.path)))) continue;
    if (!own(f)) { f.skipped = 'ignored'; continue; }
    if (f.bytes > MAX_READ_BYTES) { f.skipped = 'size'; continue; }
    const t = readText(f.path);
    if (typeof t === 'string') f.text = t; else f.skipped = 'unreadable';
  }
  const special = Object.fromEntries([...SPECIAL, ...ARCHIVE].map((p) => [p, readText(p) ?? '']));
  // D176, jobs pl3 and pl8: what tools/plan-shrink.mjs moved off the plan's lines (movedFrom).
  const proofItems = movedFrom(files.map((f) => f.path), readText);
  const commits = readHistory(git, head, { inside: Boolean(git(['rev-parse', '--show-prefix']).trim()), most: MOST_COMMITS });
  const planSince = planCommit(commits);           // before the next line: in a shallow copy its oldest commit may be the only one with the plan
  if (shallow) for (const c of commits) if (!c.parents.length) c.files = [];
  // D46's candidates: the files of the base's tree, as partners.awk is given them.
  const candidates = new Set(git(['ls-tree', '-r', '--name-only', '-z', head]).split('\0').filter(Boolean));
  const served = servedPaths(files.find((f) => f.path === 'site/build.mjs')?.text);
  // Asked once, for the imports that name no tracked file: which of them does git ignore (fetched apart)?
  const ignored = (paths) => ignoredIn(root, paths);
  return { files, ignored, goalText: special['aisle/GOAL.md'], planText: planFrom((p) => special[p], PLAN_FILE).text, decisionsText: special['decisions/DECISIONS.md'], commits, planSince, cochangeCandidates: candidates, served, head, builtAt: new Date().toISOString(), python, proofItems, readCap: MAX_READ_BYTES, alwaysRead: SPECIAL, apart };
}

/**
 * Writes `path` from `pieces` of text, whole or not at all: a reader never finds half a map. The half-written file has a name
 * nobody can know and must be new ('wx'), so nothing that lies there already, a link too, is written through.
 */
function writeAtomic(path, pieces) {
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const fd = openSync(tmp, 'wx');
    try { for (const text of pieces) writeFileSync(fd, text); } finally { closeSync(fd); }
    renameSync(tmp, path);
  } catch (e) { try { unlinkSync(tmp); } catch { /* it was never made */ } throw e; }
}

/** What a run that was stopped in the middle left half written goes; one of the last hour may be a run's that still works. */
function clearHalves(dir) {
  for (const f of readdirSync(dir)) {
    if (!/^(graph\.json|MAP_REPORT\.md)\.\d+\.[a-z0-9]+\.tmp$/.test(f)) continue;
    try { if (Date.now() - lstatSync(join(dir, f)).mtimeMs > 3_600_000) unlinkSync(join(dir, f)); } catch { /* in use, or gone already */ }
  }
}

/**
 * graph.json's text in pieces, so a big map's 100 MB are never held as one string (job mm2). One node or link per line:
 * valid JSON, a fifth smaller than indented JSON (6.1 against 7.6 MB on this repo, 2026-10-24), and a grep for a path
 * prints exactly the lines about it.
 */
function* graphText({ nodes, edges, ...head }) {
  const rows = function* (xs) { for (let i = 0; i < xs.length; i += 5000) yield `${i ? ',\n' : ''}${xs.slice(i, i + 5000).map((x) => JSON.stringify(x)).join(',\n')}`; };
  yield `${JSON.stringify(head).slice(0, -1)},\n"nodes": [\n`;
  yield* rows(nodes);
  yield '\n],\n"edges": [\n';
  yield* rows(edges);
  yield '\n]}\n';
}

/**
 * Build, check and write the map of the project at `root`, with `report` (the map → MAP_REPORT.md's text) beside it.
 * → { graph, out, ms, older, apart }, `older` true when there may be commits older than those read, `apart` as collect says.
 * Throws when the map breaks its own rules.
 */
export function makeMap({ root, at = null, out = null, untracked = false, python = true, shallow = false, report }) {
  const t0 = Date.now();
  const inputs = collect({ root, at, untracked, python, shallow });
  const graph = buildMap(inputs);
  const errs = validateMap(graph);
  if (errs.length) throw new Error(`the map breaks its own rules:\n  ${errs.join('\n  ')}`);
  graph.build_ms = Date.now() - t0;
  const dir = out || join(root, '.aisle-map');
  mkdirSync(dir, { recursive: true });
  clearHalves(dir);
  writeAtomic(join(dir, 'graph.json'), graphText(graph));
  writeAtomic(join(dir, 'MAP_REPORT.md'), [report(graph)]);
  return { graph, out: dir, ms: graph.build_ms, older: inputs.commits.length >= MOST_COMMITS, apart: inputs.apart };
}

// ================ from tools/map-program.mjs
// The program itself: which folder, what is missing, what is said at the end.

/** Where a map file is drawn: the page reads it in the browser, and sends it nowhere. */
const PAGE = 'https://aisle.abstractobjective.dev/aisle/plan/#map';
const FOLDER = '.aisle-map';

/** The folder's own .gitignore: git then leaves the folder out of every commit, and no file of the person's is changed. */
const KEEP_OUT = '# Made by AIsle\'s map program. The map is made again each time, so git leaves this folder out of every commit.\n*\n';
const USAGE = `Makes the map of a project: its goal in the middle, its plan's jobs, its files, and the code no job explains.
  node map.mjs                  in the project's folder, or one inside it
  node map.mjs --dir <folder>   a project in another folder
It writes graph.json and MAP_REPORT.md in the project's ${FOLDER}/ folder, changes nothing else, and contacts nothing.
Folders to list by name only, such as other people's code, stand in a file ${MAP_IGNORE}, one folder to a line.`;

/** What keeps a map from being made, in words for the person: no fault of the program's. */
class NotYet extends Error {}
const isThere = (p) => { try { statSync(p); return true; } catch { return false; } };
const isFolder = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const firstLine = (e) => (String(e?.stderr || e?.message || e).split(/\r?\n/).find((l) => l.trim()) || '').replace(/^(fatal|error):\s*/, '').trim();

/**
 * The project that the folder `dir` is in: the nearest folder with aisle/PLAN.md, `dir` itself or one above it in the same
 * git repository. → { root, shallow }. Throws NotYet, saying what is missing and what to ask for.
 */
export function findProject(dir) {
  if (!isFolder(dir)) throw new NotYet(`No map yet: there is no folder ${dir} on this computer.`);
  let up = null, shallow = false, own = true, why = '';
  try {
    const [cdup = '', part = '', inside = ''] = gitIn(dir)(['rev-parse', '--show-cdup', '--is-shallow-repository', '--is-inside-work-tree']).split(/\r?\n/);
    up = cdup.trim(); shallow = part.trim() === 'true'; own = inside.trim() === 'true';
  } catch (e) {
    if (e.code === 'ENOENT') throw new NotYet('No map yet: git, which keeps a project\'s history, was not found on this computer. Install it from https://git-scm.com, then ask for the map again in a new chat.');
    why = firstLine(e);
    if (!/not a git repository/i.test(why)) throw new NotYet(`No map yet: git would not read ${dir}. It says: ${why}`);
  }
  if (!own) throw new NotYet(`No map yet: the git history in ${dir} belongs to files in another place, and the map reads only what is in the project's own folder.`);
  // A folder reached through a link is not under its own parents, so the way up starts from its real place.
  let at = up ? realpathSync.native(dir) : dir;
  let root = null;
  for (let left = (up || '').split('/').filter((s) => s === '..').length; ; left--) {
    if (isThere(join(at, PLAN_FILE))) { root = at; break; }
    if (left <= 0) break;
    at = dirname(at);
  }
  if (root && !standing(root)(PLAN_FILE)?.isFile()) throw new NotYet(`No map was made: ${join(root, PLAN_FILE)} is a link, or lies behind one, and the map reads only what is in the project itself. Put the file itself there, then ask again.`);
  if (!root && up === null) throw new NotYet(`No map yet: ${dir} has neither a plan (${PLAN_FILE}) nor a git history, and the map is made from both. Ask your Claude to set up git here, save a first version and bring the project into AIsle, then ask for the map again.`);
  if (!root) throw new NotYet(`No map yet: this project has no plan (no ${PLAN_FILE} in ${at}). Ask your Claude to bring this project into AIsle, which writes its goal and its plan with you, then ask for the map again.`);
  if (up === null) throw new NotYet(`No map yet: ${dir} has no git history, which the map is made from. Ask your Claude to set up git here and save a first version, then ask for the map again.`);
  try { gitIn(root)(['rev-parse', '--quiet', '--verify', 'HEAD^{commit}']); } catch {
    throw new NotYet('No map yet: nothing is saved in this project\'s git history so far. Ask your Claude to save a first version (a commit), then ask for the map again.');
  }
  return { root, shallow };
}

/** The folder the map goes in, made with its .gitignore before anything else is in it. One already there stays as it is. */
function mapFolder(root) {
  const dir = join(root, FOLDER);
  const st = standing(root)(FOLDER);
  if (st?.isSymbolicLink()) throw new NotYet(`No map was made: ${dir} is a link to another folder, and the map is written only inside the project. Remove the link, then ask again.`);
  if (st && !st.isDirectory()) throw new NotYet(`No map was made: ${dir} is a file, and the map goes into a folder of that name. Move that file away, then ask again.`);
  mkdirSync(dir, { recursive: true });
  // Windows writes a new file through a link that leads to nothing yet, so a link here is refused, not written.
  if (standing(root)(`${FOLDER}/.gitignore`)?.isSymbolicLink()) throw new NotYet(`No map was made: ${join(dir, '.gitignore')} is a link to another place, and the map is written only inside the project. Remove the link, then ask again.`);
  try { writeFileSync(join(dir, '.gitignore'), KEEP_OUT, { flag: 'wx' }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  return dir;
}

/** A text of the project's own, as one line that a terminal and a chat can take: nothing but its letters, and not endless. */
const plain = (s, most = 300) => { const t = String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, ' ').trim(); return t.length > most ? `${t.slice(0, most - 1)}…` : t; };
const num = (n) => Number(n || 0).toLocaleString('en-US');
const many = (n, one, more = `${one}s`) => `${num(n)} ${n === 1 ? one : more}`;
const share = (a, b) => (b ? ` (${Math.round((a / b) * 100)}%)` : '');
const ending = (p) => /\.[A-Za-z0-9]+$/.exec(p)?.[0].toLowerCase() || 'no ending';

/** [x, …] counted by `key`, the most first: ".tsx 5, .go 4". */
const counted = (xs, key, most = 6) => {
  const n = new Map();
  for (const x of xs) n.set(key(x), (n.get(key(x)) || 0) + 1);
  const all = [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return `${all.slice(0, most).map(([k, v]) => `${k} ${num(v)}`).join(', ')}${all.length > most ? ' and others' : ''}`;
};
const known = new WeakMap();

/** What of the map `g` is worth a person's word. The program's lines and the report say the same: worked out once. */
function facts(g) {
  if (!known.has(g)) {
    const files = g.nodes.filter((n) => n.kind === 'file');
    const byName = files.filter((n) => (n.role === 'code' || n.role === 'test') && isCode(n.path) && !isScannable(n.path) && !isPython(n.path));
    known.set(g, { ...mapFacts(g, { own: false }), files, byName, jobs: g.nodes.filter((n) => n.kind === 'job') });
  }
  return known.get(g);
}

/** The files of the languages it looks inside that it did not: "2 (1 over 1.0 MB, 1 could not be opened)", or "none". */
function unlooked(g) {
  const u = g.unread;
  if (!u.files) return 'none';
  const words = { size: `over ${sizeText(MAX_READ_BYTES)}`, ignored: `named in ${MAP_IGNORE}` };
  return `${num(u.files)} (${Object.entries(u.byWhy).map(([why, n]) => `${num(n)} ${words[why] || 'could not be opened'}`).join(', ')}); the biggest is ${plain(u.biggest.path)}`;
}
const ROLES = { code: 'code', test: 'tests', doc: 'documents', config: 'settings', asset: 'pictures and the like', vendor: 'other people\'s code' };

/** MAP_REPORT.md for a project that is not AO's: the map in words, the goal first, then what nobody has explained yet. */
export function projectReport(g) {
  const f = facts(g);
  const L = [];
  const list = (items, most, line, more = 'more, all in graph.json') => { for (const x of items.slice(0, most)) L.push(`- ${line(x)}`); if (items.length > most) L.push(`- ... and ${num(items.length - most)} ${more}`); };
  const size = (n) => (n.lines ? many(n.lines, 'line') : `${num(Math.max(1, Math.round((n.bytes || 0) / 1024)))} KB`);
  L.push('# The map of this project, in words', '');
  L.push(`**The goal:** ${plain(g.goal, 1000) || 'not written yet. It belongs on the first line of aisle/GOAL.md.'}`, '');
  L.push(`Made ${String(g.built_at).slice(0, 16).replace('T', ' ')} UTC from the files git tracks, as they stood in the project's folder then (newest commit \`${String(g.built_at_commit).slice(0, 7)}\`). To see it drawn, open ${PAGE}, press "Open a map file" and choose graph.json, the file beside this one: the page reads it in your browser and sends nothing. The map does not follow the project by itself; to have it made again, say "make the map of this project" to your Claude.`, '');
  L.push('graph.json holds the plan with its people, the decisions, the first lines of commits, the names in the code and the short values set in it, so also a password that somebody wrote there. Share it, and this file, only with people who may see all that.', '');
  L.push('## What is on it', '');
  L.push(`- ${many(f.jobs.length, 'job')} of the plan${f.jobs.length ? `: ${counted(f.jobs, (j) => j.status)}` : ` (${PLAN_FILE} has no Job line yet)`}.`);
  L.push(`- ${many(f.files.length, 'file')}: ${counted(f.files, (n) => ROLES[n.role] || 'others', 7)}.`);
  L.push(`- The map looks inside JavaScript, TypeScript and Python files, for their functions, classes and imports.${f.byName.length ? ` ${many(f.byName.length, 'code or test file')} in other languages (${counted(f.byName, (n) => ending(n.path))}) ${f.byName.length === 1 ? 'is' : 'are'} on it by name only.` : ''}`);
  L.push(`- JavaScript, TypeScript and Python files that it did not look inside: ${unlooked(g)}.`);
  L.push('- An import by a name that the project set up for itself (a workspace such as @shop/ui, a path in tsconfig.json) may stand on it as somebody else\'s package.', '');
  L.push('## What the code is for', '');
  L.push('A file is tied to a job when the job\'s line in the plan names the file, or a commit that changed it; and when a commit that changed it names that one job, by its id in its first line, as in "b2: the basket keeps its items". A commit that changed more than 30 files ties none.', '');
  L.push(`- Code files tied to a job: ${num(f.coverage.code.tied)} of ${num(f.coverage.code.total)}${share(f.coverage.code.tied, f.coverage.code.total)}.`);
  const folders = Object.entries(f.coverage.byFolder).sort((a, b) => b[1].total - a[1].total || (a[0] < b[0] ? -1 : 1));
  if (folders.length > 1) L.push(`- By folder: ${folders.slice(0, 12).map(([k, b]) => `${k} ${num(b.tied)} of ${num(b.total)}`).join(', ')}${folders.length > 12 ? ' and others' : ''}.`);
  L.push('', `## Code that no job explains (${num(f.gaps.length)})`, '');
  if (f.gaps.length) { L.push('No job\'s line names these, and no commit ties them to a job; the biggest first. Your Claude can say which job each belongs to, or which job the plan lacks.', ''); list(f.gaps, 30, (n) => `\`${n.id}\` (${size(n)})`); } else L.push(f.coverage.code.total ? 'None: a job explains every code file.' : 'None: there is no code here yet.');
  const open = f.jobsNoFile.filter((j) => j.status !== 'done'), done = f.jobsNoFile.filter((j) => j.status === 'done');
  L.push('', `## Jobs tied to no file (${num(open.length)} open, ${num(done.length)} done)`, '');
  if (f.jobsNoFile.length) { L.push('An open job may have none yet. A done one changed no file, or no commit names it.', ''); list([...open, ...done], 20, (j) => `${j.id.slice(4)} (${j.status}): ${j.label}`); } else L.push('None.');
  if (f.topFiles.length) { L.push('', '## The files that served the most jobs', ''); list(f.topFiles, 10, (n) => `\`${n.id}\`: ${many(n.jobs.length, 'job')} (${n.jobs.slice(0, 6).map((j) => j.job).join(', ')}${n.jobs.length > 6 ? ', ...' : ''})`); }
  L.push('', '## Worth a look', '');
  L.push(`- Files that import each other in a ring, so that a change of one can break the others: ${f.cycles.length ? '' : 'none.'}${f.cycles.slice(0, 5).map((c) => `${c.slice(0, 8).map((x) => `\`${x}\``).join(', ')}${c.length > 8 ? ` and ${num(c.length - 8)} more` : ''}`).join('; ')}${f.cycles.length > 5 ? `; and ${num(f.cycles.length - 5)} more rings` : ''}`);
  L.push(f.coverage.tests.total ? `- JavaScript, TypeScript and Python code that no test file imports or names: ${num(f.untested.length)} of ${many(f.read, 'file')}.` : '- There are no test files here that the map knows (names like cart.test.js or test_cart.py, or a folder tests/).');
  if (g.outside.length) { L.push('', `## Imports of files git ignores (${num(g.outside.length)})`, ''); list(g.outside, 10, (x) => x); }
  L.push('', `## What does not add up (${num(g.problems.length)})`, '');
  if (g.problems.length) { L.push('Lines of the plan that break its rules, imports of files that are not there, and files that could not be read.', ''); list(g.problems, 20, (x) => plain(x, 500), 'more (graph.json, "problems")'); } else L.push('Nothing.');
  L.push('');
  return L.join('\n');
}

/** What git does not track yet, and does not ignore: a folder with nothing tracked in it is one. The plan is on the map. */
const untracked = (root) => { try { return gitIn(root)(['ls-files', '--others', '--exclude-standard', '--directory', '--no-empty-directory', '-z']).split('\0').filter((p) => p && !p.startsWith('aisle/')); } catch { return []; } };

/**
 * What is said when the map `g` is made: what it is, how to see it, what is not on it. `file` and `report`: where the two
 * files are; `bytes`: the map's size; `ms`: how long it took; `loose`: what git does not track yet; `older`, `shallow`: there
 * is work older than was read, or than this copy holds; `apart`: what git tracks and is no file of the project's own.
 */
export function said(g, { file, report, bytes, ms, loose, older = false, shallow = false, apart = { links: [], modules: [] } }) {
  const f = facts(g);
  const { tied, total } = f.coverage.code;
  const L = [`The map of this project is made: ${file}`];
  L.push(g.goal ? `In the middle, the goal: ${plain(g.goal)}` : 'The middle is empty: this project\'s goal is not written yet. It belongs on the first line of aisle/GOAL.md; ask your Claude to write it with you.');
  L.push(`Around it: ${many(f.jobs.length, 'job')} of the plan and ${many(f.files.length, 'file')}, worked out in ${(ms / 1000).toFixed(1)} s.`);
  L.push(!total ? 'There is no code in it yet.' : !tied ? `No job explains ${total === 1 ? 'the one code file' : `any of the ${num(total)} code files`} yet.`
    : `A job explains ${num(tied)} of the ${many(total, 'code file')}${tied < total ? `; no job explains the other ${num(total - tied)}` : ''}.`);
  L.push(bytes <= MAP_FILE_MAX_BYTES ? `To see it: open ${PAGE}, press "Open a map file" and choose that file. The page reads it in the browser and sends nothing.`
    : `AIsle's page cannot draw it: the file is ${sizeText(bytes)}, and the page opens map files up to ${sizeText(MAP_FILE_MAX_BYTES)}. In the project's folder, make a file named ${MAP_IGNORE} that lists the folders to show by name only, one to a line, and make the map again.`);
  // The .gitignore keeps the folder out of commits, but not where git tracks it already, or the person's own says otherwise.
  const ours = (p) => p.startsWith(`${FOLDER}/`);
  const inGit = f.files.some((n) => ours(n.path)) || loose.some(ours);
  L.push(`The same in words: ${report}. ${inGit ? `Both files stay on this computer until the next commit, which would take them along: git does not leave the folder ${FOLDER} out here. Ask your Claude to take that folder out of git first.` : `Both files stay on this computer: git leaves the folder ${FOLDER} out of every commit.`}`);
  L.push('Before you send either file to anybody: they hold the plan with its people and the short values set in the code, so also a password that somebody wrote there.');
  const not = [];
  const fresh = loose.filter((p) => !ours(p));
  const some = (xs) => `${xs.slice(0, 3).join(', ')}${xs.length > 3 ? ', ...' : ''}`;
  if (fresh.length) not.push(`${many(fresh.length, 'file or folder', 'files or folders')} that git does not track yet (${some(fresh)}). What belongs to the project comes onto the map once it is saved in git; passwords and downloaded packages do not belong there.`);
  if (f.byName.length) not.push(`the inside of ${many(f.byName.length, 'code or test file')} in other languages than JavaScript, TypeScript and Python (${counted(f.byName, (n) => ending(n.path))}): they are on the map by name.`);
  if (g.unread.files) not.push(`the inside of some JavaScript, TypeScript and Python files: ${unlooked(g)}.`);
  if (apart.modules.length) not.push(`${many(apart.modules.length, 'folder')} with a git history of ${apart.modules.length === 1 ? 'its' : 'their'} own (${some(apart.modules)}): an import of a file in there is among what does not add up.`);
  if (apart.links.length) not.push(`${many(apart.links.length, 'link')} to another place (${some(apart.links)}): the map follows none.`);
  if (shallow) not.push('older work: this copy of the project holds only its newest commits, so what came before ties no file to a job.');
  else if (older) not.push(`older work: the map reads the newest ${num(MOST_COMMITS)} commits.`);
  if (not.length) L.push('Not on it:', ...not.map((x) => `- ${x}`));
  if (g.problems.length) L.push(`${many(g.problems.length, 'thing')} ${g.problems.length === 1 ? 'does' : 'do'} not add up, such as an import of a file that is not there: see the end of MAP_REPORT.md.`);
  return L.map((x) => plain(x, 2000)).join('\n');
}

/** The program: → its exit code, 0 when a map was made. `say` and `warn` print. */
export function main(argv, { cwd = process.cwd(), say = (t) => console.log(t), warn = (t) => console.error(t) } = {}) {
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) { say(USAGE); return 0; }
  if (argv.length && !(argv.length === 2 && argv[0] === '--dir' && argv[1])) { warn(`Not understood: ${argv.join(' ')}\n${USAGE}`); return 1; }
  try {
    const { root, shallow } = findProject(resolve(cwd, argv[1] ?? '.'));
    const { graph, out, ms, older, apart } = makeMap({ root, out: mapFolder(root), shallow, report: projectReport });
    const file = join(out, 'graph.json');
    say(said(graph, { file, report: join(out, 'MAP_REPORT.md'), bytes: statSync(file).size, ms, loose: untracked(root), older, shallow, apart }));
    return 0;
  } catch (e) {
    // git's own words are its first line; the program's own fault is told in two, so that it can be passed on.
    const why = e.stderr ? firstLine(e) : String(e?.message ?? e).split(/\r?\n/).slice(0, 2).map((l) => l.trim()).join(' ');
    warn(plain(e instanceof NotYet ? e.message : e.code === 'ENOBUFS' ? 'No map was made: this project\'s git history is too big to be read at once.' : `No map was made. ${why.replace(/[.\s]*$/, '')}. ${HELP_LINE}`, 1000));
    return 1;
  }
}

// Started as the program, not imported: by the real path, in any case (the plugin's hooks/sleep.mjs says why).
const realPath = (p) => { try { return realpathSync.native(p).toLowerCase(); } catch { return resolve(p).toLowerCase(); } };
const isMain = Boolean(process.argv[1]) && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url));

// ================ from engine/aisle/help.mjs
// Where to ask when something goes wrong: the one line that AIsle shows everywhere.
const engineHelp = (() => {

/** The address for help: the privacy page's own, which the terms and security.txt also give. */
const HELP_EMAIL = 'abstractobjective.dev@gmail.com';

/** How long an answer takes, in days: the privacy page's "We answer within 30 days." */
const HELP_DAYS = 30;

/** The docs: a quickstart and a page for each step people got stuck on (job wb2), on the site's own host. */
const HELP_DOCS = 'https://abstractobjective.dev/aisle/docs/';

/** The help room's link. Empty until the room exists in Ofir's account (wall 73, docs/WALLS.md); then its link goes here. */
const HELP_ROOM = '';

/** The answer time, in the privacy page's own words. */
const HELP_REPLY = `we answer within ${HELP_DAYS} days`;

/**
 * The one help line. In a chat the parts are the bare addresses; a page passes them in as links (each part is put in
 * as it is, so a page escapes its own). The room is named only once it exists: "ask in <room>".
 */
function helpLine({ docs = HELP_DOCS, email = HELP_EMAIL, room = HELP_ROOM && `the help room ${HELP_ROOM}` } = {}) {
  const read = room ? `Read ${docs}, ask in ${room},` : `Read ${docs}`;
  return `Stuck? ${read} or write to ${email} (${HELP_REPLY}).`;
}

/** The line as a chat shows it: "Stuck? Read <docs> or write to <address> (we answer within 30 days)." */
const HELP_LINE = helpLine();

return { HELP_LINE };
})();

// ================ from engine/aisle/plan.mjs
// The plan's reader: aisle/PLAN.md's lines (Owner, Overseer, Domain, Sub-domain, Job, each with its fields) into a tree,
// with every line it could not read, or that breaks a rule of the plan, named as a problem. Text in, data out.
const enginePlan = (() => {

const KINDS = ['Owner', 'Overseer', 'Domain', 'Sub-domain', 'Job'];
const STATUSES = ['done', 'in progress', 'blocked', 'not started'];

// D72: a job may carry "| priority low" or "| priority optional" ("maybe in the end"). Normal when absent.
// Low and optional jobs are counted apart, so they never lower the percent done of what is required.
const PRIORITIES = ['high', 'normal', 'low', 'optional'];

// D107: a job on the parked shelf ("| step shelf") is optional too: an idea kept, not work owed.
const isOptional = (n) => n.kind === 'Job' && (n.priority === 'low' || n.priority === 'optional' || n.step === 'shelf');

// D104, bugs in the plan: what a job is ("| type bug", shaped like priority), the step of the base it serves
// ("| step 2": 1 to 6 as aisle/GOAL.md numbers them, "proof" for the proof and the company around it (D109), "shelf"
// for the parked shelf, D107), the proof a done job names ("| evidence: commit 3e26a91; live: stamp ..."), and
// a job closed without being done ("| closed: dropped, <reason>"). A plan asks for proof from a date with
// "| proof from 2026-10-20" on its Owner line (D109); from then a done line with no evidence is a problem.
// D111: "type role" is a standing role (a chat that guides people, say): never slot work, outside the job states.
const TYPES = ['bug', 'feature', 'decision', 'wall', 'to-see', 'chore', 'idea', 'role'];
const STEPS = ['1', '2', '3', '4', '5', '6', 'proof', 'shelf'];
const EVIDENCE_FORMS = 'commit <hash>, test <name>, log <line>, live: <where>, seen: <who, when>, file <path> or none recorded';

// D76, D85: a department is a tag on a Domain line, "| dept product", from a fixed list of seven; no new
// level. `name` is how the whole-project view (Ofir's drawing 1, 2026-10-18) writes it; `long` is its full
// name where there is room.
const DEPARTMENTS = [
  { key: 'management', name: 'Management', long: 'Management' },
  { key: 'product', name: 'Product', long: 'Product' },
  { key: 'marketing', name: 'Marketing & Sales', long: 'Marketing & Sales' },
  { key: 'finance', name: 'Finance', long: 'Finance' },
  { key: 'legal', name: 'Legal', long: 'Legal' },
  { key: 'people', name: 'HR / AI / People', long: 'HR / AI workers and overseers / People' },
  { key: 'support', name: 'Customer Success / Support', long: 'Customer Success / Support' },
];
const DEPT_KEYS = DEPARTMENTS.map((d) => d.key);
const RANK = Object.fromEntries(KINDS.map((k, i) => [k.toLowerCase(), i]));

// ---- reading a line in one pass (the review of D81, third round). A plan, an edit and a receipt are members' words,
// and read_plan reads them on the server, which answers nothing else meanwhile. Regexes that share a run of blanks
// between two parts (\s*([^:|]*?)\s*:, \s*\|\s*, (.*?)\s*$) try every way to share it when the rest fails: one line of
// "Job" and 15,000 spaces with no ":" held a parse for more than 20 minutes, a title of 15,000 spaces for 0.6 s. Each
// such regex is read here by hand, in one pass, giving what it gave; test/plan-report.test.mjs holds each to the old
// regex on short lines of blanks, line ends, colons and bars.
const BLANKS = /\s*/y;
const BLANK = /\s/;

/** "." takes no line end, so a regex's (.*)$ fails on one: these. */
const LINE_ENDS = /[\n\r\u2028\u2029]/;

/** Where the blanks from `i` on end. */
const blanksEnd = (s, i) => { BLANKS.lastIndex = i; BLANKS.exec(s); return BLANKS.lastIndex; };

/** Where the blanks just before `i` start, looking back no further than `from`. */
const blanksStart = (s, i, from = 0) => { while (i > from && BLANK.test(s[i - 1])) i--; return i; };

// A node line → [line, kind, label, rest] as LINE gave it, /^(owner|overseer|domain|sub-domain|subdomain|sub domain|
// job)\b\s*([^:|]*?)\s*:\s*(.*)$/i, or null: the label is what runs to the first ":" (a "|" before it: no node line),
// trimmed; the rest is what follows the ":" and its blanks, and holds no line end. A U+2028 or U+2029 in it is read as a
// blank: with one, the line was no node line, so a job was in no list and no problem said so (mission bugs, 2026-12-23).
const LINE_KIND = /^(owner|overseer|domain|sub-domain|subdomain|sub domain|job)\b/i;
const COLON_OR_BAR = /[:|]/g;
function readNodeLine(body) {
  const k = LINE_KIND.exec(body);
  if (!k) return null;
  COLON_OR_BAR.lastIndex = k[0].length;
  const c = COLON_OR_BAR.exec(body);
  if (!c || c[0] !== ':') return null;
  let rest = body.slice(blanksEnd(body, c.index + 1));
  if (LINE_ENDS.test(rest) && LINE_ENDS.test(rest = rest.replace(/[\u2028\u2029]/g, ' '))) return null;
  return [body, k[1], body.slice(k[0].length, c.index).trim(), rest];
}

/**
 * `s` split at the "|"s a split by /\s+\|\s+|\s*\|\s*(?=<names>\b)/ cut it at, in one pass: a "|" cuts, with the blanks
 * on both its sides, when it has a blank on each side or when one of the names (`ahead`, a sticky regex) follows it and
 * its blanks; any other "|" stays in the text. `both`: as /\s+\|\s+(?=<names>\b)/ cut it, blanks on each side and a
 * name after. `keep`: the cuts are kept between the pieces, as a split by the regex in brackets kept them.
 */
function cutAtBars(s, ahead, { both = false, keep = false } = {}) {
  const out = [];
  let p = 0;
  for (let bar = s.indexOf('|'); bar >= 0; bar = s.indexOf('|', bar + 1)) {
    const a = blanksStart(s, bar, p);
    const t = blanksEnd(s, bar + 1);
    const blanked = a < bar && t > bar + 1;
    const named = () => { ahead.lastIndex = t; return ahead.test(s); };
    if (both ? blanked && named() : blanked || named()) {
      out.push(s.slice(p, a));
      if (keep) out.push(s.slice(a, t));
      p = t;
      bar = t - 1;
    }
  }
  out.push(s.slice(p));
  return out;
}

// A field's key words (a status, type, step, priority, department) are a few short ones, so only a value short enough to
// be one is lowercased; a parse lowercases every line's (the fifth round's fifth check: each edit drawn on a plan parses
// it again, and lowercasing a character of "İ " costs 31 ns, of "aa" 0.4, so 16 statuses of 15,700 characters of "İ "
// cost 3.0 to 3.3 times the reference room, types 4.9 and steps 6.6, each read with the case first). Lowercasing never
// makes a blank, a dot, a dash or a shorter text, so what is read is what it was.
/** The index just past `s`'s `n`-th character that `re` (global, one character) finds, or -1 when it has fewer. */
const pastNth = (s, n, re) => {
  re.lastIndex = 0;
  for (let i = 0; i < n; i++) if (!re.exec(s)) return -1;
  return re.lastIndex;
};
const STATUS_LETTER = /[^\s._-]/g;

/** "In-Progress", "todo", "DONE." → one of STATUSES, or null when it is not a status at all. */
function normaliseStatus(s) {
  let v = String(s ?? '');
  // Past twelve letters it can only be "blocked" and words after it, which its first eight letters say.
  const long = pastNth(v, 13, STATUS_LETTER) >= 0;
  if (long) v = v.slice(0, pastNth(v, 8, STATUS_LETTER));
  const t = v.replace(/[\s._-]+/g, ' ').trim().toLowerCase();
  if (long) return t.startsWith('blocked ') ? 'blocked' : null;
  if (!t) return null;
  if (t === 'done' || t === 'complete' || t === 'completed' || t === 'finished') return 'done';
  if (t === 'in progress' || t === 'doing' || t === 'started' || t === 'working') return 'in progress';
  if (t === 'blocked' || t.startsWith('blocked ')) return 'blocked';
  // D111: "waiting" names nothing that holds the job, so it is no longer read as blocked; parsePlan says so in a problem.
  if (t === 'not started' || t === 'todo' || t === 'to do' || t === 'new' || t === 'open' || t === 'waiting') return 'not started';
  return null;
}

// A field's items, cut at each "," or ";" (`seps`) and trimmed. As split(/\s*[,;]\s*/) cut them, in one pass (the review
// of D81, third round: that regex looked again at a run of spaces from each of its places, 1.4 s for one line of
// 15,000 spaces); its pieces were trimmed already, as the blanks on each side went with the comma.
const cutItems = (s, seps = /[,;]/) => String(s ?? '').split(seps).map((x) => x.trim());

// "None.", "nothing", "none yet": no blocker either. Kept as words, they held the job for ever (mission bugs, 2026-12-23).
const NO_BLOCKER = /^(?:(?:none|nothing|nobody|no one)(?: yet| now| so far)?|[-–—]|n\/a)[.!]*$/i;

/** The whole field says that nothing blocks: one of those, or "no" (in a list, "no" is a word like any other). */
const noBlocker = (t) => !t || NO_BLOCKER.test(t) || /^no[.!]*$/i.test(t);

// "none" is no id in a list either (f20: "Blocks: none; wall: approve the code" read "none" as a word of the note).
const splitIds = (s) => {
  const t = String(s ?? '').trim();
  if (noBlocker(t)) return [];
  return cutItems(t).filter((x) => x && !/\s/.test(x) && !NO_BLOCKER.test(x));
};

// What in a Blocks field is not an id (a wall, a sentence) is kept as words, e.g. "wall WALLS 4, name
// and invite three testers": a plan written by people says why, and that is not a list of ids.
const blockWords = (s) => {
  const t = String(s ?? '').trim();
  if (noBlocker(t)) return '';
  return cutItems(t).filter((x) => /\s/.test(x) && !NO_BLOCKER.test(x)).join(', ');
};

/** Do these words only say a job's title over, or a part of it ("a1 (the cart)", a1 being "The cart page")? */
const saysTitle = (words, title) => {
  const fold = (s) => ` ${s.slice(0, 300).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^(?:the|an?) /, '')} `;
  const w = fold(words);
  return w.trim() !== '' && fold(title).includes(w);
};

/**
 * The job ids that one item of a Blocks field says in a sentence's way, or null when it is words: "a1 and b2" (each a job
 * of the plan, or a word with a digit, as an id is taken in a list), "job a1", "a1 (the cart)" (a job of the plan, with its
 * own title in brackets). Read as words they held the job for ever, also once a1 and b2 were done, and nothing said so.
 * Other brackets are words, and hold: "a1 (after Ann says go)", "a1 (who: Ann)". `titleOf(id)` is the title of a job of the
 * plan, else null. tools/plan-shrink.mjs asks without the plan's jobs, so the ids stay on a line whose note moves to its file.
 */
const idsInWords = (item, titleOf = () => null) => {
  const ids = [];
  for (const piece of item.replace(/\s+/g, ' ').split(/ (?:and|&|\+) /i)) {
    const m = /^(?:job )?([^\s()]+)(?: \(([^()]*)\))?$/i.exec(piece);
    if (!m) return null;
    const title = titleOf(m[1]);
    if (m[2] === undefined ? title === null && !/\d/.test(m[1]) : title === null || !saysTitle(m[2], title)) return null;
    ids.push(m[1]);
  }
  return ids;
};
const WAIT_KINDS = ['decision', 'wall', 'job', 'date'];
const REF_KINDS = ['decision', 'wall', 'bug', 'file'];
const LINK_FORM = { decision: 'D81', wall: 'wall 4', job: 'job a10', bug: 'bug r7', file: 'file path/in/the/repo', date: 'date 2026-10-25' };
const formsOf = (kinds) => { const f = kinds.map((k) => `a ${k} (${LINK_FORM[k]})`); return `${f.slice(0, -1).join(', ')} or ${f.at(-1)}`; };

/** One token of a waits: or links: field → { kind, id } or null. */
function readLink(token) {
  const t = String(token ?? '').trim();
  let m;
  // A decision row, the commonest, is read by its characters, as /^D(\d{1,5})$/ read it (the review of D81, fourth
  // round: 45,000 rows on 16 lines took 21 ms of a 24 ms parse).
  if (t.charCodeAt(0) === 68 && t.length >= 2 && t.length <= 6) {
    let d = 1;
    while (d < t.length && t.charCodeAt(d) >= 48 && t.charCodeAt(d) <= 57) d++;
    if (d === t.length) return { kind: 'decision', id: `D${Number(t.slice(1))}` };
  }
  if ((m = /^wall\s+(\d{1,4})$/i.exec(t))) return { kind: 'wall', id: String(Number(m[1])) };
  if ((m = /^(job|bug)\s+([A-Za-z0-9][A-Za-z0-9._#-]{0,35})$/i.exec(t))) return { kind: m[1].toLowerCase(), id: m[2] };
  if ((m = /^file\s+(\S+)$/i.exec(t))) return { kind: 'file', id: m[1].replace(/^\.\//, '') };
  if ((m = /^date\s+(\d{4}-\d{2}-\d{2})$/i.exec(t)) && isDay(m[1])) return { kind: 'date', id: m[1] };
  return null;
}

/** "2026-10-25", and a real day of the calendar (not 2026-02-30). */
function isDay(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ''))) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** A path a link may name: inside the repo, with "/" between folders. */
const goodPath = (p) => !/^(\/|[A-Za-z]:|~)/.test(p) && !p.split('/').includes('..') && !p.includes('\\');
function readLinkField(text, allowed) {
  const links = [], bad = [];
  // Each link kept is looked up, not searched for (the review of D81, third round: 3.5 s for 16 lines of 2,000 rows),
  // in a set for its kind, so no key is built for it (the fourth round).
  const kept = new Map();
  for (const tok of cutItems(text)) {
    if (!tok) continue;
    const c = tok.charCodeAt(0);
    if ((c === 45 || c === 78 || c === 110) && /^(none|-|n\/a)$/i.test(tok)) continue;
    const l = readLink(tok);
    if (!l || !allowed.includes(l.kind)) bad.push(tok);
    else if (l.kind === 'file' && !goodPath(l.id)) bad.push(tok);
    else {
      let ids = kept.get(l.kind);
      if (!ids) kept.set(l.kind, (ids = new Set()));
      if (!ids.has(l.id)) { ids.add(l.id); links.push(l); }
    }
  }
  return { links, bad };
}

/** An evidence field → { items: [{ kind, text }], bad: [item] }. Items are split by ";". */
function readEvidence(text) {
  const items = [], bad = [];
  for (const it of cutItems(text, ';').filter(Boolean)) {
    let m;
    if ((m = /^commit\s+([0-9a-f]{7,40})$/i.exec(it))) items.push({ kind: 'commit', text: m[1].toLowerCase() });
    else if ((m = /^(test|log)\s+(\S.*)$/i.exec(it))) items.push({ kind: m[1].toLowerCase(), text: m[2].trim() });
    else if ((m = /^(live|seen)\s*:?\s+(\S.*)$/i.exec(it)) || (m = /^(live|seen)\s*:\s*(\S.*)$/i.exec(it))) items.push({ kind: m[1].toLowerCase(), text: m[2].trim() });
    else if (/^none recorded$/i.test(it)) items.push({ kind: 'none recorded', text: '' });
    // D113: a file the job made, a path inside the repo ("file <path>" or "file: <path>"), read by hand, as a regex
    // with a run of blanks on each side of an optional ":" tried every way to share them.
    else if (/^file(?=[\s:])/i.test(it)) {
      const path = repoPath(it.slice(4).replace(/^\s*:?\s*/, ''));
      if (isRepoPath(path)) items.push({ kind: 'file', text: path }); else bad.push(it);
    } else bad.push(it);
  }
  return { items, bad };
}

/**
 * An hours field (D115) → { lo, hi } or null: the agent-hours a job's build is estimated at, one number ("3",
 * "2.5 h") or a range ("6-8", "6 to 8"). More than 0 and at most 1,000; the estimate reads it, nothing else does.
 */
function readHours(text) {
  const m = /^(\d{1,4}(?:\.\d{1,2})?)(?:\s*(?:-|–|to)\s*(\d{1,4}(?:\.\d{1,2})?))?\s*(?:h|hours?|agent-hours?)?$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const lo = Number(m[1]), hi = m[2] === undefined ? lo : Number(m[2]);
  return lo > 0 && hi >= lo && hi <= 1000 ? { lo, hi } : null;
}

/**
 * An adds field (D115) → { pcs } or null: the PCs a job brings when it is done, "pc", "a pc" or "2 pcs" (1 to 20), so
 * the estimate counts an added PC from the job that sets it up (the laptop joins as a worker PC, D113's cl9).
 */
function readAdds(text) {
  const m = /^(?:(\d{1,2})\s+|a\s+)?pcs?$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const pcs = m[1] === undefined ? 1 : Number(m[1]);
  return pcs >= 1 && pcs <= 20 ? { pcs } : null;
}

// ---- D111, the job states' fields (engine/aisle/states.mjs reads them; nothing here ranks):
//
//   | pushed: 2026-10-20 Ofir          a person's dated push (one per person: "2026-10-20 Ada, 2026-10-21 Mira")
//   | due: 2026-10-25                  the day it is due
//   | latest: 2026-11-08               the latest day it may end (job tl7: a record's Latest beside its Target, due:)
//   | until: the first person connects Copilot    an outside event nobody here can cause
//   | wall: hands, money               the kind of the person's act that holds it: hands, money, consent, live
//   | type role                        a standing role, outside the job states
//   | waits: date 2026-10-25           a day it waits for (a token of "waits:", beside jobs and walls)
//
// A node carries pushed, due, until and wallKinds only when its line types them, so a line without them parses to
// the same node as before.
// D228 (job tl14): a row may wait on a person only for a real kind, named on the row. D111's four come first; the three
// after them are D228's kinds the four do not hold: deleting data, a standing task or rule on the person's accounts or
// computer, and the person's own judgment of what they asked to see. A look at the AI's own checked work is no kind (D228),
// so there is no "look". Public words are "consent" (their own).
const WALL_KINDS = ['hands', 'money', 'consent', 'live', 'delete', 'rule', 'judgment'];

/** Whether a "wall:" value is the kinds field: each item one word (else it is an older plan's own words). */
const wallKindsField = (v) => cutItems(v).every((x) => x && !/\s/.test(x));

/** A wall field → { kinds, bad }: the kinds it names, in WALL_KINDS order, and the items that are none of them. */
function readWallKinds(text) {
  const said = new Set(), bad = [];
  for (const it of cutItems(text)) {
    if (!it) continue;
    const k = it.toLowerCase().replace(/\.$/, '');
    if (WALL_KINDS.includes(k)) said.add(k); else bad.push(it);
  }
  return { kinds: WALL_KINDS.filter((k) => said.has(k)), bad };
}

/** A pushed field → { pushes: [{ date, who }], bad }: one push per person, the newest date kept when one is said twice. */
function readPushed(text) {
  const by = new Map(), bad = [];
  for (const it of cutItems(text)) {
    if (!it) continue;
    const m = /^(\d{4}-\d{2}-\d{2})\s+(\S.{0,59})$/.exec(it);
    if (!m || !isDay(m[1])) { bad.push(it); continue; }
    const who = m[2].trim(), key = who.toLowerCase();
    if (!by.has(key) || by.get(key).date < m[1]) by.set(key, { date: m[1], who });
  }
  return { pushes: [...by.values()], bad };
}
const CHECK_FORMS = 'test <path>, commit, live, file <path>, grep "<text>" <path>, grep! "<text>" <path> (not found) or judge "<clause>"';
const MODELS = ['haiku', 'sonnet', 'opus'];
const MODEL_MOST = Math.max(...MODELS.map((x) => x.length));

/** D167, job ni5: the machine roles, the words of a Slots: line's "role" and of a job line's "role:". */
const ROLES = ['brain', 'build', 'review', 'research'];
const ROLE_MOST = Math.max(...ROLES.map((x) => x.length));

// ---- D216, job tl12: one stage open at a time ------------------------------------------------------------------------
// AIsle's seven stages (D211); one is open (aisle/STAGE.md's "Open stage: <n>" line). A job line says its stage with
// "stage: <n>"; a line with none is the pool. next and fill give the open stage's jobs first, then the pool, then the
// other stages (byStage); test/stage-gate.test.mjs refuses a new line of another stage (stageRefusals).
/** The stages a "stage:" field may name, 1 to STAGE_MOST. */
const STAGE_MOST = 7;
const STAGE_VALUE = /^[1-7]$/;

/** The paths an "owns:" field holds on the line; more go in the job's mission file. */
const OWNS_ON_LINE = 4;

/** The characters of a Domain's or Sub-domain's "goal:", so the chain each worker gets keeps it whole. */
const GOAL_MOST = 160;

/**
 * D203 (job gf1): the characters of the project's goal, its one written home aisle/GOAL.md line 1 and the Owner line's
 * copy of it, the chain packet's goal cap (CHAIN_CAPS.goal). Every chat in a room gets it first, cut at this one cap.
 */
const PROJECT_GOAL_MOST = 200;
const BUDGET_MOST = { turns: 1000, minutes: 600 };

/** A path as a loop field writes it, "./" dropped. */
const repoPath = (p) => String(p ?? '').trim().replace(/^\.\//, '');

/**
 * A path the loop's fields may name (the gate and the overseer act on it, cl2's review R2): inside the repo as a "file"
 * link's (goodPath), one word, and none of the shapes a file scope cannot be: no ":" (a URL, a drive), no "$" or "%" (a
 * variable), no leading "-" (an option), no empty or "." folder ("a//b", "a/./b"), nothing in ".git". A last "/" says a
 * folder. `isRepoPath`: the same, naming one file, so no glob.
 */
const isLoopPath = (p) => Boolean(p) && !/[\s:$%]/.test(p) && p[0] !== '-' && goodPath(p)
  && p.replace(/\/$/, '').split('/').every((s) => s && s !== '.' && s.toLowerCase() !== '.git');
const isGlob = (p) => /[*?[\]{}]/.test(p);
const isRepoPath = (p) => isLoopPath(p) && !isGlob(p);

/**
 * Whether a glob holds a fixed character, one every path it matches must have, read the way the gate reads owns
 * (gate.mjs globRegExp): a character outside "*", "?", "/" and a closed "[…]"; in a "{…}" (closed or not) only when
 * every branch holds one. One pass, no expansion.
 */
function namesSomething(g) {
  let i = 0;
  const seq = (depth) => {
    let fixed = false;
    while (i < g.length) {
      const c = g[i];
      if (depth && (c === ',' || c === '}')) return fixed;
      if (c === '{') {
        if (depth >= BRACES_DEEP) { i = g.length; return true; }   // too deep to read: globReachesGit refuses it
        i++;
        let every = true;
        for (;;) { if (!seq(depth + 1)) every = false; if (i >= g.length) break; if (g[i++] === '}') break; }
        if (every) fixed = true;
        continue;
      }
      if (c === '[') { const cls = globClassAt(g, i); if (cls) { i = cls.end + 1; continue; } }
      if (c !== '*' && c !== '?' && c !== '/') fixed = true;
      i++;
    }
    return fixed;
  };
  return seq(0);
}

/**
 * An owns item that names the whole repo, which scopes nothing (job bh5: by what it matches, not by its spelling).
 * ".", "./", and every glob with no fixed character: "*", "**", "**\/*", "*\/**", "?*", "{*}", "{*,x}", "[!.]*",
 * "[a-z]*". Such a glob names no file or folder, only a shape of name, so the gate's match (any top-level name, or
 * every folder's files) covers the repo or all but a sliver of it. One fixed character anywhere ("*.md", "*\/x.mjs",
 * "**\/*.test.mjs", "{tools}/**") limits every path matched to the ones that hold it, so the item scopes.
 */
const wholeRepo = (p) => p === '' || p === '.' || !namesSomething(p.replace(/\/$/, ''));

/**
 * The "[…]" that starts at `i` of a glob → { end, src }: where its "]" is, and the RegExp class it stands for. null when
 * it is no class, and its "[" is then a character like any other: never closed, longer than a class can be meant, or one
 * no RegExp takes. A folder may be named so: Next.js's "app/blog/[post-id]" holds "t-i", a range that runs backwards,
 * and one such path in an owns field made every reader of the plan throw, so nobody could read or edit it (mission bugs,
 * 2026-12-23). The overseer reads a glob with this (oversee.mjs globRegExp), the gate with a verbatim copy.
 */
function globClassAt(g, i) {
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

/**
 * Whether a class as globClassAt gives it ("[a-z.]", "[^/]"; a "\" in it is doubled) takes the character `x`, or with `any`
 * its capital. Job nb2: read by hand, as a RegExp is compiled for the one character it is asked: 4 µs for each of the
 * 85,000 classes a plan of 512,000 characters may hold, and its "now" asks two of each.
 */
function classTakes(src, x, any = false) {
  const not = src[1] === '^', end = src.length - 1, X = any ? x.toUpperCase() : x;
  let hit = false;
  for (let k = not ? 2 : 1; k < end && !hit; k++) {
    if (src[k] === '\\') k++;
    const from = src[k];
    if (src[k + 1] === '-' && k + 2 < end) { k += 2; if (src[k] === '\\') k++; }
    hit = (x >= from && x <= src[k]) || (X >= from && X <= src[k]);
  }
  return hit !== not;
}

/** The most "{" inside one another, the most spellings of one glob, and the most tokens they take, before it is too large to read. */
const BRACES_DEEP = 20, GLOB_SPELLINGS = 256, GLOB_WORK = 20_000;

/**
 * An owns glob that singles out a ".git" folder (job bh6): one of its folder names, read the way the gate reads it, can
 * be ".git" (in any case, as Windows reads it) with the "." given by the glob itself, a "." or a "[…]" that names
 * "." (".gi?", "{.git,docs}", ".g*", "**\/.gi[t]", ".[g]it", "*.git", ".*"). A "*", "?", "**" or a "[!…]" matches .git
 * only as it matches every name ("**\/config", "*\/x.mjs", "?git"); those stay accepted, and the gate's own deny of any
 * path in .git (gate.mjs owned) holds them. A glob too large to read (over GLOB_SPELLINGS) is refused, not trusted.
 * The glob is read the way the gate reads it (gate.mjs globRegExp): "{a,b}" is a or b (an unclosed "{" closes at the
 * end), a bare "**" (no "/" after it) is "*" or "*\/**\/*", and a class that matches "/" is that class or "/" (the gate's
 * takes no "/" since job nb3, so this is wider, the safe side).
 * Job nb2: in one pass, its spellings counted and never written out: a plan of 256,000 characters of such globs took 3.3 s
 * to parse, 256 lists of tokens made for each of them. What is carried along is how much of ".git" the folder name being
 * read may hold so far, over every spelling at once, as bits: 1 << k for its first k characters, and none when it cannot.
 */
function globReachesGit(g) {
  const GIT = '.git';
  let i = 0, left = GLOB_WORK, over = false, found = false;
  // One more character, which may be the next one of ".git"; a "*", which is any run of characters but a "."; a "/", where
  // the name ends and the next one starts.
  const plus = (at, may) => { let to = 0; for (let k = 0; k < GIT.length; k++) if (at & (1 << k) && may(GIT[k], k)) to |= 1 << (k + 1); return to; };
  const star = (at) => { let to = at; for (let k = 1; k < GIT.length; k++) if (to & (1 << k)) to |= 1 << (k + 1); return to; };
  const ends = (at) => { if (at & (1 << GIT.length)) found = true; return 1; };
  const seq = (depth, from) => {
    const out = { n: 1, first: 0, at: from };   // its spellings, the tokens of the first one, and the name being read
    const then = (n, first, at) => {
      left -= out.n * n * (out.first + first);
      if (left < 0 || out.n * n > GLOB_SPELLINGS) over = true;
      out.n *= n; out.first += first; out.at = at;
    };
    while (i < g.length && !over) {
      const c = g[i];
      if (depth && (c === ',' || c === '}')) return out;
      if (c === '{') {
        if (depth >= BRACES_DEEP) { over = true; break; }
        i++;
        let n = 0, first = 0, at = 0;
        for (;;) {
          const one = seq(depth + 1, out.at);
          if (!n) first = one.first;
          n += one.n; at |= one.at;
          if (n > GLOB_SPELLINGS) over = true;
          if (over || i >= g.length) break;
          if (g[i++] === '}') break;
        }
        then(n, first, at);
        continue;
      }
      if (c === '*' && g[i + 1] === '*') {
        i += 2;
        const at = star(out.at);
        if (g[i] === '/') then(1, 1, at); else then(2, 1, at | ends(at));
        continue;
      }
      const cls = c === '[' ? globClassAt(g, i) : null;
      if (cls) {
        i = cls.end + 1;
        const at = plus(out.at, (x, k) => (k ? classTakes(cls.src, x, true) : cls.src[1] !== '^' && classTakes(cls.src, x)));
        if (classTakes(cls.src, '/')) then(2, 1, at | ends(out.at)); else then(1, 1, at);
        continue;
      }
      if (c === '*' || c === '?' || c === '/') { i++; then(1, 1, c === '*' ? star(out.at) : c === '/' ? ends(out.at) : plus(out.at, (x, k) => k > 0)); continue; }
      let e = i + 1, at = out.at;
      while (e < g.length && !'*?[{/'.includes(g[e]) && !(depth && (g[e] === ',' || g[e] === '}'))) e++;
      for (let k = i; k < e && at; k++) at = plus(at, (x) => g[k] === x || g[k] === x.toUpperCase());
      then(1, 1, at);
      i = e;
    }
    return out;
  };
  const all = seq(0, 1);
  ends(all.at);
  return over || found;
}
const OPEN_QUOTES = '"“', CLOSE_QUOTES = '"”';

/**
 * An owns field's items, trimmed (job bh10): cut at each ";", and at each "," outside a "{…}", so a brace glob
 * ("{tools,test}/**", "docs/{a,b}.md", "{a,{b,c}}/x") is one item, as the gate reads one glob (gate.mjs globRegExp:
 * a "}" with no "{" open is a character). A "{" left open takes the rest of the field, or up to its next ";", into its
 * item, which readOwns refuses. One pass. The gate cuts its job file's owns line with a verbatim copy (gate.mjs).
 */
function ownsItems(text) {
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

/** Whether an owns item leaves a "{" open, as ownsItems reads it: then a "," after it cuts nothing (bh10). */
const braceOpen = (p) => ownsItems(`${p},`).length === 1;

/**
 * An owns field → { paths, mission, none, bad }: the paths in the order said, "see mission", "none" (only that word: "-"
 * says nothing filled in), and the rest; an item naming the whole repo is bad, as it scopes nothing, and so is a glob
 * that matches .git (bh6) or leaves a "{" open (bh10).
 */
function readOwns(text) {
  const paths = [], bad = [], kept = new Set();
  let mission = false, none = false;
  for (const it of ownsItems(text)) {
    if (!it) continue;
    if (/^see\s+(?:the\s+)?mission$/i.test(it)) { mission = true; continue; }
    if (/^none$/i.test(it)) { none = true; continue; }
    const p = repoPath(it);
    if (/^(-|n\/a)$/i.test(it) || !isLoopPath(p) || wholeRepo(p) || (isGlob(p) && globReachesGit(p)) || braceOpen(p)) bad.push(it);
    else if (!kept.has(p)) { kept.add(p); paths.push(p); }
  }
  return { paths, mission, none, bad };
}

/** A checks field's items: cut at each ";" outside quotes ("…" or “…”), so a judge's clause may hold one. One pass. */
function cutChecks(s) {
  const out = [];
  let from = 0, open = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (open) { if (CLOSE_QUOTES.includes(c)) open = false; } else if (OPEN_QUOTES.includes(c)) open = true;
    else if (c === ';') { out.push(s.slice(from, i).trim()); from = i + 1; }
  }
  out.push(s.slice(from).trim());
  return out;
}

/** `s` starting with a quote → { text, after }: what runs to its last closing quote, trimmed, and what follows it; or null. */
function quotedHead(s) {
  if (!OPEN_QUOTES.includes(s[0])) return null;
  for (let i = s.length - 1; i > 0; i--) if (CLOSE_QUOTES.includes(s[i])) return { text: s.slice(1, i).trim(), after: s.slice(i + 1) };
  return null;
}

/** One check → { kind, path?, text? } or null: test and file name a path, grep and grep! a quoted text and a path, judge a quoted clause. */
function readCheck(item) {
  const t = String(item ?? '').trim();
  const head = /^(test|commit|live|file|grep!?|judge)(?=[\s"“]|$)/i.exec(t);
  if (!head) return null;
  const kind = head[1].toLowerCase();
  const rest = t.slice(head[0].length).trim();
  if (kind === 'commit' || kind === 'live') return rest ? null : { kind };
  if (kind === 'test' || kind === 'file') { const path = repoPath(rest); return isRepoPath(path) ? { kind, path } : null; }
  const q = quotedHead(rest);
  if (!q || !q.text) return null;
  if (kind === 'judge') return q.after.trim() ? null : { kind, text: q.text };
  // grep and grep!: the quoted text, a blank, then one path.
  const path = repoPath(q.after);
  return /^\s/.test(q.after) && isRepoPath(path) ? { kind, text: q.text, path } : null;
}

/** A checks field → { checks, bad }; a check said twice is kept once. */
function readChecks(text) {
  const checks = [], bad = [], kept = new Set();
  for (const it of cutChecks(String(text ?? ''))) {
    if (!it) continue;
    const c = readCheck(it);
    if (!c) { bad.push(it); continue; }
    const key = `${c.kind}\n${c.text ?? ''}\n${c.path ?? ''}`;
    if (!kept.has(key)) { kept.add(key); checks.push(c); }
  }
  return { checks, bad };
}

/**
 * A budget field → { turns?, minutes? } or null: "150t 60m", "60m", "150 turns, 60 minutes"; each unit at most once,
 * turns 1 to 1,000 and minutes 1 to 600 (the gate, aisle/GATE.md, holds the caps a try runs under).
 */
function readBudget(text) {
  const t = String(text ?? '').trim();
  // Short before any regex: two runs of blanks around a comma could otherwise be tried every way (the review of D81).
  if (!t || t.length > 40) return null;
  const m = /^(\d{1,4})\s*(t|turns?|m|mins?|minutes?)(?:\s*,?\s*(\d{1,4})\s*(t|turns?|m|mins?|minutes?))?$/i.exec(t);
  if (!m) return null;
  const out = {};
  for (const [n, u] of [[m[1], m[2]], [m[3], m[4]]]) {
    if (n === undefined) continue;
    const key = /^t/i.test(u) ? 'turns' : 'minutes';
    const v = Number(n);
    if (key in out || v < 1 || v > BUDGET_MOST[key]) return null;
    out[key] = v;
  }
  return out;
}

/** A goal field → its words, the quotes around them dropped, or '' when it says nothing. */
function readGoal(text) {
  const t = String(text ?? '').trim();
  const q = t.length >= 2 && OPEN_QUOTES.includes(t[0]) && CLOSE_QUOTES.includes(t.at(-1));
  return (q ? t.slice(1, -1) : t).trim();
}

/**
 * A parked field (D107) → { date, words, reason } or null. Written `2026-10-20, "maybe in the end", <reason>`:
 * the day the idea was said, the person's own words in quotes, and one line on why it waits.
 */
function readParked(text) {
  const m = /^(\d{4}-\d{2}-\d{2})\s*,\s*["“](.+?)["”]\s*,\s*(\S.*)$/.exec(String(text ?? '').trim());
  return m ? { date: m[1], words: m[2].trim(), reason: m[3].trim() } : null;
}

/** A closed field → { how: 'dropped' | 'duplicate' | 'superseded', by, reason } or null. */
function readClosed(text) {
  const m = /^(dropped|duplicate\s+of\s+(\S+?)|superseded\s+by\s+(\S+?))\s*[,;:]\s*(\S.*)$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const how = m[1].toLowerCase().startsWith('dropped') ? 'dropped' : m[1].toLowerCase().startsWith('duplicate') ? 'duplicate' : 'superseded';
  return { how, by: m[2] || m[3] || '', reason: m[4].trim() };
}

// The names a field may start with. A "|" with no spaces still starts a field when one of these follows it:
// only the names an older plan had (the review of 2026-10-20, finding 10), so "a|b|step works" stays one
// title. The newer fields (type, step, waits, held, links, evidence, closed, parked, proof) start after " | ".
const FIELD_NAMES = 'owner|agent|status|priority|dept|blocks|done when';

// The cuts split(/\s+\|\s+|\s*\|\s*(?=(?:<names>)\b)/i) made, by cutAtBars (the regex took the square of a run of blanks).
const FIELD_AHEAD = new RegExp(`(?:${FIELD_NAMES})\\b`, 'iy');
const splitFields = (s, keep = false) => cutAtBars(s, FIELD_AHEAD, { keep });

// A type's key has at least as many characters as its value has letters, less the dot it may end with; a step's,
// a priority's and a department's as many as its value once that dot and the blanks around it are off (pastNth).
const LETTER = /\S/g;
const longest = (list) => Math.max(...list.map((x) => x.length));
const TYPE_MOST = longest(TYPES) + 1, STEP_MOST = longest(STEPS), PRIORITY_MOST = longest(PRIORITIES), DEPT_MOST = longest(DEPT_KEYS);
const noDot = (v) => (v.endsWith('.') ? v.slice(0, -1) : v);

/** A short value's key word, lowercased, or null past `most` characters (then it is none of the list's). */
const keyWord = (v, most) => (v.length > most ? null : v.toLowerCase());
const typeKey = (v) => (pastNth(v, TYPE_MOST + 1, LETTER) >= 0 ? null : noDot(v.replace(/\s+/g, '-')).toLowerCase().replace(/^to-?see$/, 'to-see'));
const stepKey = (v) => keyWord(noDot(v).trim(), STEP_MOST);

// "type", "step" and "proof from" need no colon, so in an older plan's free text ("type-safe, strict mode",
// "step 2: validation") they are a field only when the name is a word of its own and the value is a known
// one, or one word (a typo such as "type bugg" is still reported). Anything else stays the line's own words.
const oneWord = (v) => /^\S+$/.test(v);

// "2026-10-20, strict from 2026-11-02": a "proof from" value that holds "strict from" too (D113, R30 part 1b §3b).
const STRICT_IN_PROOF = /^(\S+?)\s*[,;]\s*strict from(?=\s|:|$)\s*:?\s*(.*)$/i;

/** A field's text → the value of its "step" field, or null when it is no step field (free text such as "step 2: validation"). */
const stepField = (p) => {
  const m = /^step(?=\s|:|$)\s*:?\s*(.*)$/i.exec(String(p ?? '').trim());
  return m && (STEPS.includes(stepKey(m[1].trim())) || oneWord(m[1].trim())) ? m[1].trim() : null;
};

/**
 * One node line's text after "Kind id:" → { title, owner, agent, status, blockedBy, doneWhen, extra, segs }.
 * Fields are split on " | ". "Done when:" is the last field by the format, so anything after it, even a
 * "|", belongs to it. `segs`: every field after the title, in order, as { name, text }: name is null for words
 * that are no field; parsePlan keeps in `extra` the words and any typed field none of whose value reads.
 */
function parseFields(rest) {
  const out = { title: '', owner: '', agent: '', status: null, statusRaw: '', priorityRaw: '', deptRaw: '', blockedBy: [], waitNote: '', doneWhen: '', extra: [], segs: [], waitsRaw: null, heldRaw: null, linksRaw: null, typeRaw: null, stepRaw: null, evidenceRaw: null, closedRaw: null, parkedRaw: null, proofRaw: null, hoursRaw: null, addsRaw: null, wallRaw: null, pushedRaw: null, dueRaw: null, latestRaw: null, untilRaw: null,
    ownsRaw: null, checksRaw: null, budgetRaw: null, modelRaw: null, triesRaw: null, frameRaw: null, goalRaw: null, strictRaw: null, strictInProof: false, roleRaw: null, stageRaw: null, servesRaw: null };
  const parts = splitFields(rest);
  out.title = (parts.shift() || '').trim();
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i].trim();
    let m, name = null;
    // Each word ends where it ends: "owners: Ann and Ben" was read as the owner "s: Ann and Ben", "status-page: up" as the
    // status "-page: up" in the place of the job's own (mission bugs, 2026-12-23).
    if ((m = /^done when(?![\w-])\s*:?\s*(.*)$/i.exec(p))) { out.doneWhen = [m[1], ...parts.slice(i + 1)].join(' | ').trim(); break; }
    if ((m = /^owner(?![\w-])\s*:?\s*(.*)$/i.exec(p))) out.owner = m[1].trim();
    else if ((m = /^agent(?![\w-])\s*:?\s*(.*)$/i.exec(p))) out.agent = m[1].trim();
    else if ((m = /^status(?![\w-])\s*:?\s*(.*)$/i.exec(p))) out.statusRaw = m[1].trim();
    else if ((m = /^priority(?![\w-])\s*:?\s*(.*)$/i.exec(p))) out.priorityRaw = m[1].trim();
    else if ((m = /^dept\b\s*:?\s*(.*)$/i.exec(p))) out.deptRaw = m[1].trim();
    else if ((m = /^waits\s*:\s*(.*)$/i.exec(p))) { out.waitsRaw = m[1].trim(); name = 'waits'; }
    else if ((m = /^held\s*:\s*(.*)$/i.exec(p))) { out.heldRaw = m[1].trim(); name = 'held'; }
    else if ((m = /^links\s*:\s*(.*)$/i.exec(p))) { out.linksRaw = m[1].trim(); name = 'links'; }
    else if ((m = /^type(?=\s|:|$)\s*:?\s*(.*)$/i.exec(p)) && (TYPES.includes(typeKey(m[1].trim())) || oneWord(m[1].trim()))) { out.typeRaw = m[1].trim(); name = 'type'; }
    else if (stepField(p) !== null) { out.stepRaw = stepField(p); name = 'step'; }
    else if ((m = /^evidence\s*:\s*(.*)$/i.exec(p))) { out.evidenceRaw = m[1].trim(); name = 'evidence'; }
    else if ((m = /^closed\s*:\s*(.*)$/i.exec(p))) { out.closedRaw = m[1].trim(); name = 'closed'; }
    else if ((m = /^parked\s*:\s*(.*)$/i.exec(p))) { out.parkedRaw = m[1].trim(); name = 'parked'; }
    else if ((m = /^hours\s*:\s*(.*)$/i.exec(p))) { out.hoursRaw = m[1].trim(); name = 'hours'; }
    else if ((m = /^adds\s*:\s*(.*)$/i.exec(p))) { out.addsRaw = m[1].trim(); name = 'adds'; }
    // D111's fields. "wall:" is the kind of a person's act only when each of its items is one word ("wall: hands,
    // money"), so an older plan's free text ("wall: WALLS 4, testers") stays its words, as "type" does.
    else if ((m = /^wall\s*:\s*(.*)$/i.exec(p)) && wallKindsField(m[1])) { out.wallRaw = m[1].trim(); name = 'wall'; }
    else if ((m = /^pushed\s*:\s*(.*)$/i.exec(p))) { out.pushedRaw = m[1].trim(); name = 'pushed'; }
    else if ((m = /^due\s*:\s*(.*)$/i.exec(p))) { out.dueRaw = m[1].trim(); name = 'due'; }
    else if ((m = /^latest\s*:\s*(.*)$/i.exec(p))) { out.latestRaw = m[1].trim(); name = 'latest'; }
    else if ((m = /^until\s*:\s*(.*)$/i.exec(p))) { out.untilRaw = m[1].trim(); name = 'until'; }
    // D113's fields, the core loop's: six on a job line, "goal:" on a Domain or Sub-domain line.
    else if ((m = /^owns\s*:\s*(.*)$/i.exec(p))) { out.ownsRaw = m[1].trim(); name = 'owns'; }
    else if ((m = /^checks\s*:\s*(.*)$/i.exec(p))) { out.checksRaw = m[1].trim(); name = 'checks'; }
    else if ((m = /^budget\s*:\s*(.*)$/i.exec(p))) { out.budgetRaw = m[1].trim(); name = 'budget'; }
    else if ((m = /^model\s*:\s*(.*)$/i.exec(p))) { out.modelRaw = m[1].trim(); name = 'model'; }
    else if ((m = /^role\s*:\s*(.*)$/i.exec(p))) { out.roleRaw = m[1].trim(); name = 'role'; }
    // D216, job tl12: the stage of AIsle's seven a job belongs to; with none it is the pool. The colon is needed, so an
    // older line's words ("stage 1 of the plan") stay its words.
    else if ((m = /^stage\s*:\s*(.*)$/i.exec(p))) { out.stageRaw = m[1].trim(); name = 'stage'; }
    // D223, job gt1: the goal a Domain, a Sub-domain or a Job serves, "serves: G4"; the colon is needed, as for "stage:".
    else if ((m = /^serves\s*:\s*(.*)$/i.exec(p))) { out.servesRaw = m[1].trim(); name = 'serves'; }
    else if ((m = /^tries\s*:\s*(.*)$/i.exec(p))) { out.triesRaw = m[1].trim(); name = 'tries'; }
    else if ((m = /^frame\s*:\s*(.*)$/i.exec(p))) { out.frameRaw = m[1].trim(); name = 'frame'; }
    else if ((m = /^goal\s*:\s*(.*)$/i.exec(p))) { out.goalRaw = m[1].trim(); name = 'goal'; }
    else if ((m = /^proof from(?=\s|:|$)\s*:?\s*(.*)$/i.exec(p)) && oneWord(m[1].trim())) { out.proofRaw = m[1].trim(); name = 'proof'; }
    // D113: "strict from <date>" on the Owner line, as its own field or in R30's one-field form, "proof from 2026-10-20,
    // strict from 2026-11-02". Like "proof from", it is a field only when its value is one word. The tail is read on the
    // trimmed value, which starts with no blank, so no run of blanks can be shared two ways (the review of D81).
    else if ((m = /^proof from(?=\s|:|$)\s*:?\s*(.*)$/i.exec(p)) && (m = STRICT_IN_PROOF.exec(m[1].trim())) && oneWord(m[2].trim())) {
      out.proofRaw = m[1]; out.strictRaw = m[2].trim(); out.strictInProof = true; name = 'proof';
    }
    else if ((m = /^strict from(?=\s|:|$)\s*:?\s*(.*)$/i.exec(p)) && oneWord(m[1].trim())) { out.strictRaw = m[1].trim(); out.strictInProof = false; name = 'strict'; }
    else if ((m = /^blocks(?![\w-])\s*:?\s*(.*)$/i.exec(p))) { out.blockedBy = splitIds(m[1]); out.waitNote = blockWords(m[1]); }
    else if (p) { out.extra.push(p); out.segs.push({ name: null, text: p }); }
    if (name) out.segs.push({ name, text: p });
  }
  // "owners: Ann and Ben" is the owner of a line that names no other, and else the line's own words.
  const two = out.owner ? -1 : out.extra.findIndex((x) => /^owners\s*:\s*\S/i.test(x));
  if (two >= 0) {
    const [words] = out.extra.splice(two, 1);
    out.segs.splice(out.segs.findIndex((s) => s.name === null && s.text === words), 1);
    out.owner = words.slice(words.indexOf(':') + 1).trim();
  }
  out.status = normaliseStatus(out.statusRaw);
  return out;
}
const indentOf = (raw) => {
  const m = /^[ \t]*/.exec(raw)[0];
  return m.replace(/\t/g, '    ').length;
};

/**
 * A member's words as a plan problem quotes them: at most PROBLEM_QUOTE characters (the fifth round's third check: a
 * job id of 7,900 characters, said again in the problem of each of its 3,920 bad "waits:" items, made 31 million
 * characters of problems a parse, and the edits drawn on the plan compared them all, 79 to 98 times the reference
 * room). A longer one says how long it is and ends in a hash of all of it, so two that begin alike stay two problems
 * where newProblems compares them. So a problem is never longer than its own words and three of these.
 */
const PROBLEM_QUOTE = 80;
function problemQuote(v) {
  const s = String(v ?? '');
  if (s.length <= PROBLEM_QUOTE) return s;
  let h = 0x811c9dc5;   // FNV-1a, 32 bits
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  const c = s.charCodeAt(PROBLEM_QUOTE - 1);
  const head = s.slice(0, c >= 0xd800 && c <= 0xdbff ? PROBLEM_QUOTE - 1 : PROBLEM_QUOTE);
  return `${head}… (${s.length.toLocaleString('en-US')} characters, ${(h >>> 0).toString(16).padStart(8, '0')})`;
}

// ---------------------------------------------------------------- the plan's archive (D192, job pl9)
//
// tools/plan-shrink.mjs moves done stubs older than 7 days, and those of closed jobs (job nb2), from aisle/PLAN.md to
// aisle/PLAN-DONE.md, under the same Domain and Sub-domain headings, so the plan read_plan's cap counts holds the open rows
// and a week of done and closed ones. Every
// reader joins the two (tools/plan-load.mjs on disk, pickRoomPlan in a room) and parsePlan reads the joined text as one
// plan: waits, links, the ideas ledger, next ids, read_plan's counts and the page read what they read before the move.
// This file only joins texts it is given; it reads no file. Two limits stay, named here and not solved:
//   - the joined plan still counts against read_plan's node limit (PLAN_READ_LIMITS.nodes, 2,500): 585 nodes on
//     2026-11-06, and at 16.6 done jobs a day it is reached in about 115 days, when the archive needs a reading of its own
//     (886 on 2026-12-24, 6.3 more a day since then, so about 256 days on from there; job nb2);
//   - aisle/PLAN-DONE.md grows by about 3,700 characters a day (16.6 stubs of about 175, and each one's place line of
//     about 49 since pl9d's round 2 named both nodes beside it: 184 jobs made 46,420 characters on 2026-11-06, 42,129
//     for 174 with round 2's one), which only its own readers pay: the
//     loader, a parse of the joined plan, and the room's Done: block, posted with every Plan: block.

/** The line joinPlan puts between the plan and its archive; parsePlan reads the lines past it as the archive's. */
const DONE_JOIN = '<!-- aisle/PLAN-DONE.md joined below (D192): the done jobs moved out of the plan -->';

/**
 * Job pl9, round 2: an archived job's place among its parent's children, as it stood when it moved (the line toDone
 * writes right under the job's line in the archive, deeper than it), named by the nodes beside it: a <ref> is the id of
 * a job, or "<Kind>: <name>" of a heading. parsePlan puts each archived job back at its place (placeArchived), so a
 * parent lists its jobs in the order they had before the move; the line is never a note.
 * Job pl9d, round 2: the line names both nodes beside it, "after <ref> | before <ref>",
 * a side left empty at the parent's start ("after | before <ref>") or end ("after <ref> | before"), so a job whose
 * node before it has left still knows the node after it. The bar parts them: a heading's name holds no " | " (a bar
 * with a blank on each side ends a line's name), while it may hold " before ". The form written before round 2,
 * "first" or "after <ref>", is still read (readPlace), its node after it unknown.
 */
const DONE_PLACE = /^<!-- place: (?:after(?: (?<after>.+?))? (?<bar>\|) before(?: (?<before>.+))?|first|after (?<old>.+)) -->$/;

/**
 * A note → its place line read, or null: { after, before }, `after` '' at the parent's start, `before` '' at its end and
 * undefined in the form written before round 2, which names no node after the job.
 */
function readPlace(note) {
  // Job nb2: only a note of one line that ends as a place line does is tried. Without that end, or with a line separator before it
  // ("." does not take one), DONE_PLACE goes to the note's end once for each " | before" in it.
  const s = String(note ?? '');
  const m = s.endsWith(' -->') && !/[\n\r\u2028\u2029]/.test(s) ? DONE_PLACE.exec(s) : null;
  if (!m) return null;
  const g = m.groups;
  if (g.bar) return { after: g.after ?? '', before: g.before ?? '' };
  return { after: g.old ?? '', before: undefined };
}

/**
 * The archive's stand-in when the Done: block a plan names is not all in the room (withDone): one line past DONE_JOIN,
 * which parsePlan says as a problem, so read_plan and the page say the archive is missing, and how much of it is in.
 */
const DONE_MISSING = /^<!-- missing: the Done: block #([a-z0-9]{1,12}), (\d{1,3}) of (\d{1,3}) parts? in the room -->$/;

/**
 * A plan's text and its archive's → one text parsePlan reads as one plan: the plan as it is, then DONE_JOIN on a line
 * of its own, then the archive. With no archive (none, or only blanks) the plan's text itself, byte for byte.
 */
function joinPlan(planText, doneText) {
  const plan = String(planText ?? ''), done = String(doneText ?? '');
  if (!done.trim()) return plan;
  const eol = /\r\n/.test(plan) || (!plan && /\r\n/.test(done)) ? '\r\n' : '\n';
  return `${plan}${!plan || plan.endsWith('\n') ? '' : eol}${DONE_JOIN}${eol}${done}`;
}

/** The line of a job whose own name reads as one parsePlan gives (a heading's kind and number, a job's that has none). A line begins after "\n" alone: a "^" would begin one after U+2028 too. */
const GIVEN_NAME = /(?<![^\n])[^\S\n]*(?:(?:[-*+]|\d+[.)])[^\S\n]+)?job[^\S\n]+((?:owner|overseer|domain|sub-domain|job)-\d+)[^\S\n]*:/gi;

/**
 * PLAN.md text → { root, nodes, byId, problems, notes, proofFrom, strictFrom, goal, goalTree } (the Owner line's dates and the
 * project's goal, D203, '' when none).
 * Each node: { id, kind, rank, name, title, owner, agent, status, blockedBy, doneWhen, notes, line, parent, children }.
 * A Job's id is the one written after "Job"; other nodes get "<kind>-<n>". Ids are unique: a repeated
 * job id gets "#2" and a problem.
 * Job pl9 (D192): a text joined with its archive (joinPlan: aisle/PLAN.md, the DONE_JOIN line, aisle/PLAN-DONE.md)
 * reads as one plan. Past the DONE_JOIN line the Owner line is the plan's own, each Overseer, Domain and Sub-domain is
 * the plan's node of that kind and name under the same parent (a new node only when the plan has none), and each job is
 * a job of the plan under it, with `archived: true` and `doneLine`, its line in the archive. A job the plan has already
 * (one reopened since the archive was posted) is read from the plan, and its archived line is left out; so are the
 * archive's own words that are no node's note. Every line of the plan keeps its number, so a tool that edits
 * aisle/PLAN.md by a node's line can parse the joined text; an archived job's line is past the plan's last.
 */
function parsePlan(text) {
  const problems = [];
  const notes = [];
  const nodes = [];
  const byId = new Map();
  const counters = {};
  // A name given below (a heading's kind and number, a job's that has none) keeps clear of the jobs' own: a job somebody named
  // "domain-1" lost its name, or its place, to a heading, and an edit of it or a Blocks on it went there (mission fuzz).
  const taken = new Set(Array.from(String(text ?? '').matchAll(GIVEN_NAME), (m) => m[1]));
  const given = (k) => { do counters[k] = (counters[k] || 0) + 1; while (taken.has(`${k}-${counters[k]}`)); return `${k}-${counters[k]}`; };
  const dupNext = new Map();
  let root = null;
  const stack = [];
  let last = null;
  let inFence = false;
  // Each long value is cut once (problemQuote), however many problems say it: a job's id is in one problem for each
  // bad item of its fields, and in one for each job that waits on it.
  const cuts = new Map();
  const q = (v) => {
    const s = String(v ?? '');
    if (s.length <= PROBLEM_QUOTE) return s;
    let c = cuts.get(s);
    if (c === undefined) cuts.set(s, (c = problemQuote(s)));
    return c;
  };
  const waitForms = formsOf(WAIT_KINDS), linkForms = formsOf(REF_KINDS);
  // Job nb2: a field's bad items, a problem each. An item written again on its line gives the same string again, so a plan
  // full of "waits: x,x,x", 250,000 problems, holds a few strings in memory and not one for each.
  const eachBad = (bad, words) => {
    if (!bad.length) return;
    const made = new Map();
    for (const b of bad) {
      let p = made.get(b);
      if (p === undefined) made.set(b, (p = words(b)));
      problems.push(p);
    }
  };

  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  // Job pl9: past the DONE_JOIN line (joinPlan), the lines are the archive's: `archive` is that line's number, 0 before.
  let archive = 0, planFence = false;
  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    if (!archive && raw.trim() === DONE_JOIN) {
      archive = lineNo; planFence = inFence; inFence = false; last = null;
      if (root) { stack.length = 0; stack.push(root); }
      return;
    }
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; return; }
    if (!raw.trim()) return;
    const indent = indentOf(raw);
    const body = raw.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    const m = readNodeLine(body);
    if (!m || (/^#/.test(raw.trim()))) {
      // A heading, a note, a sentence: kept, never a node. The archive's own words are the plan's notes already.
      const note = raw.trim();
      // Job pl9d: the stand-in for an archive the room holds only part of (DONE_MISSING) is said as a problem, the first,
      // so read_plan "full" and the page list it before the waits on the archived jobs it leaves out.
      const gone = archive && !last ? DONE_MISSING.exec(note) : null;
      if (gone) {
        const [, stamp, have, of] = gone;
        problems.unshift(`line ${lineNo}: the plan names its archive, the Done: block #${stamp}, and ${Number(of) > 1 ? `${have} of its ${of} parts are` : 'it is not'} in the room, so its archived jobs are left out until it is posted whole again`);
        return;
      }
      // Job pl9, round 2: a job's place line (DONE_PLACE) is never a note; an archived job keeps it as its `place`, the
      // node before it, and (pl9d, round 2) its `placeBefore`, the node after it, unless the line is of the old form.
      if (last && last.kind === 'Job' && indent > last.indent) {
        const pm = readPlace(note);
        if (pm) {
          if (last.archived) { last.place = pm.after; if (pm.before !== undefined) last.placeBefore = pm.before; }
          return;
        }
      }
      if (last && indent > last.indent) last.notes.push(note); else if (!archive) notes.push(note);
      return;
    }
    let kindWord = m[1].toLowerCase().replace(/sub ?domain/, 'sub-domain');
    const rank = RANK[kindWord];
    const kind = KINDS[rank];
    const label = m[2].trim();
    const f = parseFields(m[3]);
    if (archive && root) {
      // The archive's Owner is the plan's; its headings are the plan's nodes of the same kind and name under the same
      // parent, found as a line of the plan finds its parent; a job the plan has already is read from the plan.
      if (kind === 'Owner') { stack.length = 0; stack.push(root); last = null; return; }
      if (kind === 'Job' && label && byId.has(label)) { last = null; return; }
      if (kind !== 'Job') {
        while (stack.length > 1 && (stack.at(-1).rank >= rank
          || (stack.at(-1).indent >= indent && stack.length > 1 && stack.at(-2).indent < indent))) stack.pop();
        const up = stack.at(-1) || root;
        const name = f.title || label;
        const same = up.children.find((c) => c.kind === kind && c.name === name);
        if (same) { stack.push(same); last = null; return; }
      }
    }

    let id;
    if (kind === 'Job') {
      id = label || null;
      if (!id) { id = given('job'); problems.push(`line ${lineNo}: a Job with no id; called it ${id}`); }
      // A repeated id takes the first free "#n" from 2; where the last search for this id stopped is kept, as every
      // number below it is taken (ids are never removed), so a plan of one id repeated is not read in its square.
      if (byId.has(id)) { let n = dupNext.get(id) || 2; while (byId.has(`${id}#${n}`)) n++; dupNext.set(id, n + 1); problems.push(`line ${lineNo}: job id ${q(id)} is used twice; this one is ${q(`${id}#${n}`)}`); id = `${id}#${n}`; }
    } else {
      id = given(kind.toLowerCase());
    }

    let status = f.status;
    if (kind === 'Job') {
      if (!f.statusRaw) problems.push(`line ${lineNo}: job ${q(id)} has no status; read as not started`);
      else if (!status) problems.push(`line ${lineNo}: job ${q(id)} has status "${q(f.statusRaw)}", which is not one of ${STATUSES.join(', ')}; read as not started`);
      // D111: "waiting" names nothing that holds the job, so it is read as not started, and the line is told so.
      else if (f.statusRaw.length <= 20 && f.statusRaw.replace(/[\s._-]+/g, ' ').trim().toLowerCase() === 'waiting') problems.push(`line ${lineNo}: job ${q(id)} has status "waiting", which names nothing that holds it; read as not started: write what it waits for under "waits:" (a job, a date or a wall), a person's act under "held:" with (who: ...), or an outside event under "until:"`);
      status = status || 'not started';
    }
    let priority = 'normal';
    if (f.priorityRaw) {
      const p = keyWord(noDot(f.priorityRaw), PRIORITY_MOST);
      if (PRIORITIES.includes(p)) priority = p;
      else problems.push(`line ${lineNo}: ${q(id)} has priority "${q(f.priorityRaw)}", which is not one of ${PRIORITIES.join(', ')}; read as normal`);
    }
    // D76: "| dept <key>" on a Domain line; read like priority, and never a new level.
    let dept = '';
    if (f.deptRaw) {
      const k = keyWord(noDot(f.deptRaw).trim(), DEPT_MOST);
      const said = kind === 'Job' ? q(id) : `"${q(f.title || label)}"`;
      if (kind !== 'Domain') problems.push(`line ${lineNo}: ${kind} ${said} has dept "${q(f.deptRaw)}"; a department is a tag on a Domain line, so it was left out`);
      else if (DEPT_KEYS.includes(k)) dept = k;
      else problems.push(`line ${lineNo}: Domain ${said} has dept "${q(f.deptRaw)}", which is not one of ${DEPT_KEYS.join(', ')}; drawn as its own circle`);
    }

    // D106: typed links, on a job line only.
    const said = kind === 'Job' ? `job ${q(id)}` : `${kind} "${q(f.title || label)}"`;
    let waits = [], held = '', links = [], waitsBad = [];
    // A typed field none of whose value reads stays on the page as the line's own words (finding 10).
    const unread = new Set();
    for (const [name, raw] of [['waits', f.waitsRaw], ['held', f.heldRaw], ['links', f.linksRaw]]) {
      // Kept on the page as the line's own words (the review's second check): an older plan's free text, or a field
      // put on the wrong line, is still seen.
      if (raw !== null && kind !== 'Job') { unread.add(name); problems.push(`line ${lineNo}: ${said} has a "${name}:" field; it is a field of a job line, so it is shown as its words`); }
    }
    if (kind === 'Job') {
      if (f.waitsRaw !== null) {
        const r = readLinkField(f.waitsRaw, WAIT_KINDS);
        waits = r.links;
        waitsBad = r.bad;
        if (!r.links.length && r.bad.length) unread.add('waits');
        eachBad(r.bad, (b) => `line ${lineNo}: ${said} waits for "${q(b)}", which is not ${waitForms}; a reason in words goes in "held:"`);
        if (!r.links.length && !r.bad.length) problems.push(`line ${lineNo}: ${said} has an empty "waits:" field`);
      }
      if (f.heldRaw !== null) {
        held = f.heldRaw;
        if (!held) problems.push(`line ${lineNo}: ${said} has an empty "held:" field; say what holds it`);
      }
      if (f.linksRaw !== null) {
        const r = readLinkField(f.linksRaw, REF_KINDS);
        links = r.links;
        if (!r.links.length && r.bad.length) unread.add('links');
        eachBad(r.bad, (b) => `line ${lineNo}: ${said} links "${q(b)}", which is not ${linkForms}`);
        if (!r.links.length && !r.bad.length) problems.push(`line ${lineNo}: ${said} has an empty "links:" field`);
      }
    }

    // D104: type, step, evidence and closed, on a job line; "proof from" on the Owner line.
    let type = '', step = '', evidence = null, closed = null, parked = null, proofFrom = '', hours = null, adds = null;
    let wallKinds = null, pushed = null, due = '', latest = '', until = '';
    let owns = null, checks = null, budget = null, model = '', tries = null, frame = '', goal = '', strictFrom = '';
    let role = '', stage = 0;
    for (const [name, raw] of [['type', f.typeRaw], ['step', f.stepRaw], ['evidence', f.evidenceRaw], ['closed', f.closedRaw], ['parked', f.parkedRaw], ['hours', f.hoursRaw], ['adds', f.addsRaw], ['wall', f.wallRaw], ['pushed', f.pushedRaw], ['due', f.dueRaw], ['latest', f.latestRaw], ['until', f.untilRaw],
      ['owns', f.ownsRaw], ['checks', f.checksRaw], ['budget', f.budgetRaw], ['model', f.modelRaw], ['tries', f.triesRaw], ['frame', f.frameRaw], ['role', f.roleRaw], ['stage', f.stageRaw]]) {
      if (raw !== null && kind !== 'Job') { unread.add(name); problems.push(`line ${lineNo}: ${said} has a "${name}" field; it is a field of a job line, so it is shown as its words`); }
    }
    if (f.proofRaw !== null) {
      if (kind !== 'Owner') { unread.add('proof'); problems.push(`line ${lineNo}: ${said} has "proof from"; it goes on the Owner line, so it is shown as its words`); }
      else if (/^\d{4}-\d{2}-\d{2}$/.test(f.proofRaw)) proofFrom = f.proofRaw;
      else { problems.push(`line ${lineNo}: "proof from ${q(f.proofRaw)}" is not a date (2026-10-20); read as not asking for proof`); unread.add('proof'); }
    }
    // D113: "strict from" on the Owner line, beside "proof from": from then a done job whose only evidence is "none
    // recorded" is a problem. As with "proof from", the date says when it was switched on; the engine checks no date.
    // In the one-field form a bad "strict from" shows the whole field as its words, the proof in it read all the same.
    if (f.strictRaw !== null) {
      const field = f.strictInProof ? 'proof' : 'strict';
      if (kind !== 'Owner') { unread.add(field); if (!f.strictInProof) problems.push(`line ${lineNo}: ${said} has "strict from"; it goes on the Owner line, so it is shown as its words`); }
      else if (!isDay(f.strictRaw)) { unread.add(field); problems.push(`line ${lineNo}: "strict from ${q(f.strictRaw)}" is not a date (2026-11-02); read as not strict`); }
      // A "proof from" typed but not a date has its own problem; this one is for a plan that does not type it.
      else if (!proofFrom) { unread.add(field); if (f.proofRaw === null) problems.push(`line ${lineNo}: "strict from ${f.strictRaw}" goes with "proof from <date>" on the Owner line, which this plan does not have; read as not strict`); }
      else {
        strictFrom = f.strictRaw;
        if (strictFrom < proofFrom) problems.push(`line ${lineNo}: "strict from ${strictFrom}" is before "proof from ${proofFrom}"; strict asks more than proof, so it starts on or after it`);
      }
    }
    // D113: a Domain's or Sub-domain's goal, the chain's middle line. D203 (job gf1): the Owner line's is the project's
    // goal, aisle/GOAL.md line 1, at most PROJECT_GOAL_MOST; an Overseer's or a job's is still shown as its words.
    if (f.goalRaw !== null) {
      const most = kind === 'Owner' ? PROJECT_GOAL_MOST : GOAL_MOST;
      if (kind !== 'Owner' && kind !== 'Domain' && kind !== 'Sub-domain') { unread.add('goal'); problems.push(`line ${lineNo}: ${said} has a "goal:" field; it is a field of a Domain or Sub-domain line, and the project's goal goes on the Owner line, so it is shown as its words`); }
      else if (!(goal = readGoal(f.goalRaw))) { unread.add('goal'); problems.push(`line ${lineNo}: ${said} has an empty "goal:" field; write the goal in the person's words`); }
      // Counted in characters, not UTF-16 units, so 81 emoji are 81 (cl2's review R5); a goal no longer than the limit
      // in units is inside it in characters too, so only a long one is counted.
      else if (goal.length > most) {
        const chars = [...goal].length;
        if (chars > most) problems.push(kind === 'Owner'
          ? `line ${lineNo}: ${said} has a goal of ${chars.toLocaleString('en-US')} characters; the project's goal is at most ${PROJECT_GOAL_MOST}, as aisle/GOAL.md line 1 is, so every chat gets it whole`
          : `line ${lineNo}: ${said} has a goal of ${chars.toLocaleString('en-US')} characters; a goal is at most ${GOAL_MOST}, so the chain each worker gets keeps it whole`);
      }
    }
    if (kind === 'Job') {
      if (f.typeRaw !== null) {
        const t = typeKey(f.typeRaw);
        if (TYPES.includes(t)) type = t;
        else if (unread.add('type')) problems.push(`line ${lineNo}: ${said} has type "${q(f.typeRaw)}", which is not one of ${TYPES.join(', ')}; read with no type`);
      }
      if (f.stepRaw !== null) {
        const t = stepKey(f.stepRaw);
        if (STEPS.includes(t)) step = t;
        else if (unread.add('step')) problems.push(`line ${lineNo}: ${said} has step "${q(f.stepRaw)}", which is not one of ${STEPS.join(', ')}; read with no step`);
      }
      if (f.evidenceRaw !== null) {
        const r = readEvidence(f.evidenceRaw);
        evidence = r.items;
        if (!r.items.length && r.bad.length) unread.add('evidence');
        eachBad(r.bad, (b) => `line ${lineNo}: ${said} has evidence "${q(b)}", which is not one of: ${EVIDENCE_FORMS}`);
        if (!r.items.length && !r.bad.length) problems.push(`line ${lineNo}: ${said} has an empty "evidence:" field`);
        if (r.items.length > 1 && r.items.some((x) => x.kind === 'none recorded')) problems.push(`line ${lineNo}: ${said} says "none recorded" beside a proof; keep one`);
      }
      if (f.closedRaw !== null) {
        closed = readClosed(f.closedRaw);
        if (!closed && unread.add('closed')) problems.push(`line ${lineNo}: ${said} has closed "${q(f.closedRaw)}", which is not "dropped, <reason>", "duplicate of <id>, <reason>" or "superseded by <id>, <reason>"; read as open`);
        else if (status === 'done') problems.push(`line ${lineNo}: ${said} is both done and closed without being done; keep one`);
      }
      // D107, the parked shelf: an idea kept with its date, the person's words and a reason. It gets no
      // worker and is not started; giving it a step of the base (or his "now") takes it off the shelf.
      if (f.parkedRaw !== null) {
        parked = readParked(f.parkedRaw);
        if (!parked && unread.add('parked')) problems.push(`line ${lineNo}: ${said} has parked "${q(f.parkedRaw)}", which is not <date>, "<the words>", <reason> (2026-10-20, "maybe in the end", serves no base step yet)`);
        else if (step !== 'shelf') problems.push(`line ${lineNo}: ${said} is parked but its step is ${step || 'not set'}; a parked job says "| step shelf", and a job taken off the shelf drops its "parked:"`);
      }
      // D115: the agent-hours a job's build is estimated at, read by the estimate of how long the plan takes.
      if (f.hoursRaw !== null) {
        hours = readHours(f.hoursRaw);
        if (!hours && unread.add('hours')) problems.push(`line ${lineNo}: ${said} has hours "${q(f.hoursRaw)}", which is not a number of agent-hours (3) or a range (6-8), more than 0 and at most 1,000; read with no estimate`);
      }
      // D115: the PCs a job brings when done (the laptop joining as a worker PC), read by the estimate.
      if (f.addsRaw !== null) {
        adds = readAdds(f.addsRaw);
        if (!adds && unread.add('adds')) problems.push(`line ${lineNo}: ${said} has adds "${q(f.addsRaw)}", which is not "pc" or a number of PCs (2 pcs), 1 to 20; read as adding nothing`);
      }
      // D111: the job states' fields (engine/aisle/states.mjs ranks with them).
      if (f.wallRaw !== null) {
        const r = readWallKinds(f.wallRaw);
        if (r.kinds.length) wallKinds = r.kinds; else unread.add('wall');
        eachBad(r.bad, (b) => `line ${lineNo}: ${said} has wall "${q(b)}", which is not one of ${WALL_KINDS.join(', ')} (the kind of the person's act)`);
        if (!r.kinds.length && !r.bad.length) problems.push(`line ${lineNo}: ${said} has an empty "wall:" field`);
      }
      if (f.pushedRaw !== null) {
        const r = readPushed(f.pushedRaw);
        if (r.pushes.length) pushed = r.pushes; else unread.add('pushed');
        eachBad(r.bad, (b) => `line ${lineNo}: ${said} has pushed "${q(b)}", which is not <date> <person> (2026-10-20 Ofir)`);
        if (!r.pushes.length && !r.bad.length) problems.push(`line ${lineNo}: ${said} has an empty "pushed:" field`);
      }
      if (f.dueRaw !== null) {
        if (isDay(f.dueRaw)) due = f.dueRaw;
        else if (unread.add('due')) problems.push(`line ${lineNo}: ${said} has due "${q(f.dueRaw)}", which is not a date (2026-10-25); read with no due date`);
      }
      if (f.latestRaw !== null) {
        if (isDay(f.latestRaw)) latest = f.latestRaw;
        else if (unread.add('latest')) problems.push(`line ${lineNo}: ${said} has latest "${q(f.latestRaw)}", which is not a date (2026-10-25); read with no latest day`);
      }
      if (f.untilRaw !== null) {
        if (f.untilRaw) until = f.untilRaw;
        else if (unread.add('until')) problems.push(`line ${lineNo}: ${said} has an empty "until:" field; name the outside event it waits for`);
      }
      // D113: the core loop's fields (the gate, the overseer, the chain packet and sendable read them).
      if (f.ownsRaw !== null) {
        const r = readOwns(f.ownsRaw);
        if (r.paths.length || r.mission || r.none) owns = { paths: r.paths, mission: r.mission }; else unread.add('owns');
        eachBad(r.bad, (b) => (wholeRepo(repoPath(b)) ? `line ${lineNo}: ${said} owns "${q(b)}", the whole repo, which scopes nothing; name the files or folders it may change`
          : isLoopPath(repoPath(b)) && isGlob(repoPath(b)) && globReachesGit(repoPath(b)) ? `line ${lineNo}: ${said} owns "${q(b)}", a glob that matches ".git", which a worker never changes; name the files or folders it may change`
          : braceOpen(repoPath(b)) ? `line ${lineNo}: ${said} owns "${q(b)}", a glob with an unclosed "{" (no "," after it cuts the field); close it with "}", or name the paths apart`
          : `line ${lineNo}: ${said} owns "${q(b)}", which is not a file, folder or glob inside the repo ("/" between folders; no blank, ":", "$", "%", leading "-", ".." or ".git"), "see mission" or "none"`));
        if (!r.paths.length && !r.mission && !r.none && !r.bad.length) problems.push(`line ${lineNo}: ${said} has an empty "owns:" field; name the files it may change, or "none"`);
        if (r.none && (r.paths.length || r.mission)) problems.push(`line ${lineNo}: ${said} owns "none" beside what it owns; keep one`);
        if (r.paths.length > OWNS_ON_LINE) problems.push(`line ${lineNo}: ${said} owns ${r.paths.length} paths; at most ${OWNS_ON_LINE} go on the line: list them under "Owns:" in aisle/missions/${q(id)}.md and write "owns: see mission"`);
      }
      if (f.checksRaw !== null) {
        const r = readChecks(f.checksRaw);
        if (r.checks.length) checks = r.checks; else unread.add('checks');
        eachBad(r.bad, (b) => `line ${lineNo}: ${said} has check "${q(b)}", which is not one of: ${CHECK_FORMS}`);
        if (!r.checks.length && !r.bad.length) problems.push(`line ${lineNo}: ${said} has an empty "checks:" field`);
      }
      if (f.budgetRaw !== null) {
        budget = readBudget(f.budgetRaw);
        if (!budget && unread.add('budget')) problems.push(`line ${lineNo}: ${said} has budget "${q(f.budgetRaw)}", which is not turns and minutes (150t 60m), turns 1 to ${BUDGET_MOST.turns.toLocaleString('en-US')} and minutes 1 to ${BUDGET_MOST.minutes}; read with no budget`);
      }
      if (f.modelRaw !== null) {
        const k = keyWord(noDot(f.modelRaw).trim(), MODEL_MOST);
        if (MODELS.includes(k)) model = k;
        else if (unread.add('model')) problems.push(k === 'fable' ? `line ${lineNo}: ${said} has model fable, which is kept for long-term plans that need deep reasoning, never a worker: use ${MODELS.join(', ')}; read with no model`
          : `line ${lineNo}: ${said} has model "${q(f.modelRaw)}", which is not one of ${MODELS.join(', ')}; read with no model`);
      }
      // D167, job ni5: the role a job is for; one that does not read leaves the line on jobRole's default.
      if (f.roleRaw !== null) {
        const k = keyWord(noDot(f.roleRaw).trim(), ROLE_MOST);
        if (ROLES.includes(k)) role = k;
        else if (unread.add('role')) problems.push(`line ${lineNo}: ${said} has role "${q(f.roleRaw)}", which is not one of ${ROLES.join(', ')}; read by its default role`);
      }
      // D216, job tl12: a whole number from 1 to 7; any other value is a problem and the line is read as the pool.
      if (f.stageRaw !== null) {
        if (STAGE_VALUE.test(f.stageRaw)) stage = Number(f.stageRaw);
        else if (unread.add('stage')) problems.push(`line ${lineNo}: ${said} has stage "${q(f.stageRaw)}", which is not a whole number from 1 to ${STAGE_MOST} (D216); read as the pool (no stage)`);
      }
      if (f.triesRaw !== null) {
        if (/^\d{1,2}$/.test(f.triesRaw)) tries = Number(f.triesRaw);
        else if (unread.add('tries')) problems.push(`line ${lineNo}: ${said} has tries "${q(f.triesRaw)}", which is not a whole number, 0 to 99; read with no tries`);
      }
      if (f.frameRaw !== null) {
        const p = repoPath(f.frameRaw);
        if (isRepoPath(p)) frame = p;
        else if (unread.add('frame')) problems.push(`line ${lineNo}: ${said} has frame "${q(f.frameRaw)}", which is not a path inside the repo (aisle/frames/<id>.md); read with no frame`);
      }
      if (step === 'shelf') {
        if (f.parkedRaw === null) problems.push(`line ${lineNo}: ${said} is on the shelf with no "parked:" field; add the date, the words and the reason: | parked: 2026-10-20, "maybe in the end", serves no base step yet`);
        if (status !== 'not started') problems.push(`line ${lineNo}: ${said} is on the shelf but ${status}; a shelf job is not started: give it a step of the base to start it`);
        if (!/^(none|-|)$/i.test(f.agent)) problems.push(`line ${lineNo}: ${said} is on the shelf with agent "${q(f.agent)}"; a shelf job gets no worker`);
      }
    }

    // D223, job gt1: "serves: G<n>" names the goal of the goal tree (engine/aisle/goal-tree.mjs) a node serves. A Domain, a Sub-domain
    // or a Job may say it; with none a node serves what the node above it serves. Any other value or line is kept as its words.
    let serves = '';
    if (f.servesRaw !== null) {
      if (kind === 'Owner' || kind === 'Overseer') { unread.add('serves'); problems.push(`line ${lineNo}: ${said} has a "serves:" field; it goes on a Domain, Sub-domain or Job line, so it is shown as its words`); }
      else if (/^G\d{1,2}$/i.test(f.servesRaw)) serves = f.servesRaw.toUpperCase();
      else if (unread.add('serves')) problems.push(`line ${lineNo}: ${said} has serves "${q(f.servesRaw)}", which is not a goal id (G4); read with no goal`);
    }

    const node = {
      id, kind, rank, indent, line: lineNo,
      name: kind === 'Job' ? f.title : (f.title || label),
      title: f.title, owner: f.owner, agent: f.agent, status, priority, dept, type, step,
      blockedBy: f.blockedBy, waitNote: f.waitNote, waits, waitsBad, held, links, evidence, closed, parked, doneWhen: f.doneWhen,
      extra: f.segs.filter((x) => !x.name || unread.has(x.name)).map((x) => x.text), notes: [],
      parent: null, children: [],
    };
    if (kind === 'Owner') node.proofFrom = proofFrom;
    // Only a job that says its hours carries the key, so every plan without one parses to the same nodes as before.
    if (hours) node.hours = hours;
    if (adds) node.adds = adds;
    // The same for D111's fields: a line without them parses to the same node as before.
    if (wallKinds) node.wallKinds = wallKinds;
    if (pushed) node.pushed = pushed;
    if (due) node.due = due;
    if (latest) node.latest = latest;
    if (until) node.until = until;
    // And for D113's: a line without them parses to the same node as before.
    if (owns) node.owns = owns;
    if (checks) node.checks = checks;
    if (budget) node.budget = budget;
    if (model) node.model = model;
    if (role) node.role = role;
    // D216: only a line that says its stage carries the key, so a line without it parses to the same node as before.
    if (stage) node.stage = stage;
    // D223: only a line that says its goal carries the key, so a line without it parses to the same node as before.
    if (serves) node.serves = serves;
    if (tries !== null) node.tries = tries;
    if (frame) node.frame = frame;
    if (goal) node.goal = goal;
    if (strictFrom) node.strictFrom = strictFrom;
    // Job pl9: a node read from the archive, and its line there.
    if (archive) { node.archived = true; node.doneLine = lineNo - archive; }

    if (kind === 'Owner') {
      if (root) {
        problems.push(`line ${lineNo}: a second Owner ("${q(node.name)}"); a plan has one, so its line was kept as a note`);
        notes.push(raw.trim());
        return;
      }
      root = node;
      stack.length = 0;
      stack.push(node);
    } else {
      // The parent is the nearest node above that is both a higher level and less indented. Kind
      // decides first, so a Job written at the wrong depth still lands under its domain.
      // Indentation decides only when it leaves a parent that is less indented, so a plan written
      // flat, with no indentation at all, still nests by kind.
      while (stack.length && (stack.at(-1).rank >= rank
        || (stack.at(-1).indent >= indent && stack.length > 1 && stack.at(-2).indent < indent))) stack.pop();
      let parent = stack.at(-1);
      if (!parent) {
        if (!root) {
          root = { id: taken.has('owner-0') ? given('owner') : 'owner-0', kind: 'Owner', rank: 0, indent: -1, line: 0, name: '(no owner line)', title: '', owner: '', agent: '', status: null, blockedBy: [], doneWhen: '', extra: [], notes: [], parent: null, children: [] };
          nodes.unshift(root);
          byId.set(root.id, root);
          problems.push('the plan has no Owner line; one was assumed');
        } else if (indent <= root.indent) {
          problems.push(`line ${lineNo}: ${kind} "${q(node.name)}" is not indented under the owner; placed under it`);
        }
        parent = root;
      }
      if (rank - parent.rank > 1 && kind !== 'Job') problems.push(`line ${lineNo}: ${kind} "${q(node.name)}" skips a level under ${parent.kind} "${q(parent.name)}"`);
      node.parent = parent;
      parent.children.push(node);
      stack.push(node);
    }
    nodes.push(node);
    byId.set(id, node);
    last = node;
  });

  if (inFence || planFence) problems.push('a code fence is never closed');
  if (!root) {
    root = { id: taken.has('owner-0') ? given('owner') : 'owner-0', kind: 'Owner', rank: 0, indent: -1, line: 0, name: '(empty plan)', title: '', owner: '', agent: '', status: null, blockedBy: [], doneWhen: '', extra: [], notes: [], parent: null, children: [] };
    nodes.unshift(root);
    byId.set(root.id, root);
    problems.push('no plan lines were found');
  }

  // What each job holds up: the jobs that list it under Blocks, or as "job <id>" under waits. Whether a job holds up
  // another already is looked up in a set beside the list, not searched for in it (the review of D81, fourth round:
  // 1,800 jobs waiting on one that 40,000 Blocks items name searched its list of 40,000 each, 85 ms a parse).
  for (const n of nodes) { n.holdsUp = []; n.waits ||= []; n.held ||= ''; n.links ||= []; }
  const holding = new Map();   // node → the ids its holdsUp holds
  const holdUp = (t, id) => {
    t.holdsUp.push(id);
    let ids = holding.get(t);
    if (!ids) holding.set(t, (ids = new Set()));
    ids.add(id);
  };
  const titleOf = (id) => { const j = byId.get(id); return j?.kind === 'Job' ? String(j.name ?? '') : null; };
  for (const n of nodes) {
    const words = [];
    if (n.waitNote) {
      // The items before a wall's own words (noteWall): what follows "wall:" is the wall's.
      const items = n.waitNote.split(', '), wall = items.findIndex((x) => /^wall\s*:/i.test(x)), rest = [], more = [];
      items.forEach((x, i) => { const ids = wall >= 0 && i >= wall ? null : idsInWords(x, titleOf); if (ids) more.push(...ids); else rest.push(x); });
      if (more.length) { n.blockedBy = n.blockedBy.concat(more); n.waitNote = rest.join(', '); }
    }
    // The ids kept are gathered in one pass (the review of D81, third round: each word was filtered out of the whole
    // list, the square of a Blocks field, 6 s for one parse of 16 lines of 2,000 words each).
    const kept = [];
    for (const b of n.blockedBy) {
      const t = byId.get(b);
      if (t) { holdUp(t, n.id); kept.push(b); }
      // One word with no digit ("money", "consent") is a reason, not an id: it joins the waiting note.
      else if (!/\d/.test(b)) words.push(b);
      else { kept.push(b); if (n.kind === 'Job') problems.push(`line ${n.line}: job ${q(n.id)} waits for "${q(b)}", which is not a job in the plan`); }
    }
    n.blockedBy = kept;
    if (words.length) n.waitNote = [...words, n.waitNote].filter(Boolean).join(', ');
    for (const w of n.waits) {
      if (w.kind !== 'job') continue;
      const t = byId.get(w.id);
      if (!t || t.kind !== 'Job') problems.push(`line ${n.line}: job ${q(n.id)} waits for job "${q(w.id)}", which is not a job in the plan`);
      else if (t === n) problems.push(`line ${n.line}: job ${q(n.id)} waits for itself`);
      else if (!holding.get(t)?.has(n.id)) holdUp(t, n.id);
    }
    for (const l of n.links) {
      if (l.kind !== 'bug') continue;
      const t = byId.get(l.id);
      if (!t || t.kind !== 'Job') problems.push(`line ${n.line}: job ${q(n.id)} links bug "${q(l.id)}", which is not a job in the plan`);
      else if (t.type !== 'bug') problems.push(`line ${n.line}: job ${q(n.id)} links bug "${q(l.id)}", which is not of type bug`);
    }
  }

  // D104's checks that need the whole plan: what a closed job points at, waiting on a closed job, and the
  // proof of each done job in a plan that asks for it.
  const proofFrom = root.kind === 'Owner' ? root.proofFrom || '' : '';
  // D113: in a strict plan "none recorded" is no proof (it is read only beside "proof from").
  const strictFrom = root.kind === 'Owner' ? root.strictFrom || '' : '';
  for (const n of nodes) {
    if (n.kind !== 'Job') continue;
    n.type ||= ''; n.step ||= ''; n.evidence ||= null; n.closed ||= null; n.parked ||= null;
    if (n.closed?.by) {
      const t = byId.get(n.closed.by);
      if (!t || t.kind !== 'Job') problems.push(`line ${n.line}: job ${q(n.id)} is closed as ${n.closed.how} by "${q(n.closed.by)}", which is not a job in the plan`);
      else if (t === n) problems.push(`line ${n.line}: job ${q(n.id)} is closed as ${n.closed.how} by itself`);
    }
    for (const id of new Set([...n.blockedBy, ...n.waits.filter((w) => w.kind === 'job').map((w) => w.id)])) {
      const t = byId.get(id);
      if (t?.closed) problems.push(`line ${n.line}: job ${q(n.id)} waits for ${q(t.id)}, which is closed (${t.closed.how}); take it off${t.closed.by ? `, or wait for ${q(t.closed.by)}` : ''}`);
    }
    if (proofFrom && n.status === 'done' && !n.closed) {
      if (!n.evidence?.length) problems.push(`line ${n.line}: job ${q(n.id)} is done with no evidence; from ${proofFrom} this plan names the proof of every done job: add "| evidence: commit <hash>" (or test, log, live:, seen:)`);
      // A bug whose only evidence is "none recorded" is told this once, not again for its test.
      else if (strictFrom && n.evidence.every((e) => e.kind === 'none recorded')) problems.push(`line ${n.line}: job ${q(n.id)} is done and its only evidence is "none recorded"; from ${strictFrom} this plan counts that as no proof: name a commit, test, log, live:, seen: or file, or set it back to not started`);
      else if (n.type === 'bug' && !n.evidence.some((e) => e.kind === 'test' || (!strictFrom && e.kind === 'none recorded'))) problems.push(`line ${n.line}: job ${q(n.id)} is a bug marked done; its proof is a test that failed before the fix: add "test <name>" to its evidence`);
    }
  }

  // Job pl9, round 2: each archived job goes back to the place it had among its parent's children (its `place`, the
  // line toDone wrote), so the page draws a heading's jobs, read_plan "full" lists them, and nextJobId's "the last job's"
  // series is read, in the order of the plan before the move. (Round 1 listed the archived jobs first: 28 sub-domains of
  // AO's plan changed order, and read_plan "full" showed 29 open jobs of the 33 it showed before.) No archived id is
  // ever given again whatever the order: nextJobId counts every node, of both files.
  if (archive) {
    const work = { left: FALL_WORK };
    for (const n of nodes) if (n.children.some((c) => c.archived)) n.children = placeArchived(n.children, work);
  }
  rollUp(root);
  // D203 (job gf1): the project's goal, the Owner line's "goal:" ('' when it types none).
  const goal = root.kind === 'Owner' ? root.goal || '' : '';
  // D223: the goal tree above the plan (a plan without one has none), its own problems, and a "serves:" it cannot find.
  const goalTree = parseGoalTree(text);
  for (const p of goalTree.problems) problems.push(p);
  if (goalTree.goals.length) {
    for (const n of nodes) if (n.serves && !goalTree.byId.has(n.serves)) problems.push(`line ${n.line}: ${n.kind.toLowerCase()} ${q(n.name || n.id || '')} serves ${n.serves}, which is no goal of the plan's goal tree (${goalTree.goals.map((g) => g.id).join(', ')})`);
  }
  return { root, nodes, byId, problems, notes, proofFrom, strictFrom, goal, goalTree };
}

/** How a place line names a node of a parent's children (DONE_PLACE): a job by its id, a heading by "<Kind>: <name>". */
const placeRef = (n) => (n.kind === 'Job' ? n.id : `${n.kind}: ${n.name}`);

/** Job nb2: the most steps one parse takes to find archived jobs their fallback (placeArchived). */
const FALL_WORK = 200_000;

/**
 * Job pl9, round 2: a parent's children as parsePlan read them (the plan's own, then the archive's) → the order they had
 * before the move: the plan's own in their order, each archived job at its place (DONE_PLACE), those placed first before
 * them all. Archived jobs placed at the same node keep the archive's order; a loop of places, made by hand, ends the
 * list in the archive's order.
 * Job pl9d, round 2: a place names both nodes beside the job, so each archived job is
 * placed by the first of these whose node is placed already (the plan's own, the parent's start or end, or an archived
 * job placed so), trying the archive's jobs in its order and starting again at step 1 after each one is placed:
 *   1. right after the node before it (round 2's place, and the old form's);
 *   2. its node before it gone (since removed, moved or renamed): right before the node after it;
 *   3. its node before it an archived job placed only through it (the pair names each other, the node before them
 *      gone): right before the node after it;
 *   4. both gone: right after the archived job whose place names its gone node before as that job's node after, which
 *      stood just before that node; else right before the archived job that names its gone node after as its node
 *      before. So the removed nodes' places are read from the places beside them, and dropped.
 * Every place states two nodes that stood side by side; a removal leaves each job at least one of them, or the chain
 * through its neighbours, so the parent lists what is left in the order it had, the removed node only gone.
 * Job pl9d (rv3's low 2): a job that none of these places (one with no place line, or of the old form, which names no
 * node after it, whose node before it is gone) goes after the archive's job before it, never reversing two jobs: the
 * nearest job before it in the archive that is not placed after it at any depth (by place, or a fallback chosen before),
 * after that job's own followers, which stood right after that job; with none, it goes first. Its followers come with it.
 * Only a job both of whose nodes are gone, with no place beside it naming them, can land in another gap this way.
 * Job nb2: past FALL_WORK steps of a parse (`work`, shared by its parents) such a job goes first. AIsle's own plan takes
 * none: on 2026-12-24 each of its 367 archived jobs names a node before it that is there.
 */
function placeArchived(children, work = { left: FALL_WORK }) {
  const own = children.filter((c) => !c.archived);
  const byRef = new Map();
  for (const c of children) if (!byRef.has(placeRef(c))) byRef.set(placeRef(c), c);
  const START = { start: true }, END = { end: true };
  const listed = (map, key, x) => { if (map.has(key)) map.get(key).push(x); else map.set(key, [x]); };
  // A side's node: the parent's start or end for '', a child (not the job itself), or null (none, or gone: `lost`).
  const side = (c, ref, edge) => (ref === '' ? edge : ref !== undefined && byRef.has(ref) && byRef.get(ref) !== c ? byRef.get(ref) : null);
  const lost = (ref) => (typeof ref === 'string' && ref !== '' && !byRef.has(ref) ? ref : null);
  // Each archived job, in the archive's order: its nodes before and after it (a, b) or those nodes' names when gone, and
  // where it is placed, `at` a node, right after it or right before it.
  const arch = children.filter((c) => c.archived).map((c, i) => ({ c, i, a: side(c, c.place, START), b: side(c, c.placeBefore, END), goneA: lost(c.place), goneB: lost(c.placeBefore), at: null, after: true, fell: false }));
  const jobOf = new Map(arch.map((x) => [x.c, x]));
  // A node → the jobs that name it beside them, and those placed at it.
  const beside = new Map(), placed = new Map();
  // A gone node → the jobs that stood right before it and right after it (step 4), and the first of each placed so far.
  const gone = new Map();
  for (const x of arch) {
    if (x.a) listed(beside, x.a, x);
    if (x.b && x.b !== x.a) listed(beside, x.b, x);
    for (const ref of [x.goneA, x.goneB]) if (ref !== null && !gone.has(ref)) gone.set(ref, { before: [], after: [], firstBefore: null, firstAfter: null });
    if (x.goneB !== null) gone.get(x.goneB).before.push(x);
    if (x.goneA !== null) gone.get(x.goneA).after.push(x);
  }
  // Job nb2: the jobs each of the four steps can place now, by their number in the archive, and how many. Before, every job
  // was tried again after each one placed, the square of an archive: 4,000 jobs under one heading, 64,000 characters in
  // five posts, took the server 2.7 s to read.
  const ready = [1, 2, 3, 4].map(() => ({ is: new Uint8Array(arch.length), many: 0 }));
  const now = (step, x) => { const r = ready[step - 1]; if (!x.at && !r.is[x.i]) { r.is[x.i] = 1; r.many++; } };
  const isPlaced = new Set();
  /** A node that has its place, and every job a fallback put after it before that: what can be placed beside them now. */
  const settle = (node) => {
    for (const todo = [node]; todo.length;) {
      const n = todo.pop(), x = jobOf.get(n);
      isPlaced.add(n);
      for (const y of beside.get(n) || []) now(y.a === n ? 1 : y.a ? 3 : 2, y);
      for (const y of placed.get(n) || []) if (!isPlaced.has(y.c)) todo.push(y.c);
      if (x?.goneB != null) { const g = gone.get(x.goneB); if (!g.firstBefore) for (const y of g.after) now(4, y); if (!g.firstBefore || x.i < g.firstBefore.i) g.firstBefore = x; }
      if (x?.goneA != null) { const g = gone.get(x.goneA); if (!g.firstAfter) for (const y of g.before) now(4, y); if (!g.firstAfter || x.i < g.firstAfter.i) g.firstAfter = x; }
    }
  };
  const put = (x, at, after) => {
    x.at = at; x.after = after;
    for (const r of ready) if (r.is[x.i]) { r.is[x.i] = 0; r.many--; }
    listed(placed, at, x);
    if (isPlaced.has(at)) settle(x.c);
  };
  // The jobs placed through x, at any depth (placed, or to be placed by any way), none of which can be its fallback; null
  // once the parse has taken FALL_WORK steps at it.
  const through = (x) => {
    const below = new Set([x]), read = new Set();
    for (const todo = [x]; todo.length;) {
      const y = todo.pop();
      const next = [placed.get(y.c), beside.get(y.c)?.filter((z) => !z.at)];
      for (const [ref, on] of [[y.goneB, 'after'], [y.goneA, 'before']]) {
        if (ref === null || read.has(gone.get(ref)[on])) continue;
        read.add(gone.get(ref)[on]);
        next.push(gone.get(ref)[on].filter((z) => !z.at));
      }
      for (const z of next.flatMap((l) => l || [])) {
        if (--work.left < 0) return null;
        if (!below.has(z)) { below.add(z); todo.push(z); }
      }
    }
    return below;
  };
  for (const n of [START, END, ...own]) settle(n);
  for (let left = 0; ;) {
    const step = ready.findIndex((r) => r.many) + 1;
    if (step) {
      const x = arch[ready[step - 1].is.indexOf(1)], before = step === 4 && x.goneA !== null ? gone.get(x.goneA).firstBefore : null;
      if (step === 4) put(x, (before ?? gone.get(x.goneB).firstAfter).c, before !== null);
      else put(x, step === 1 ? x.a : x.b, step === 1);
      continue;
    }
    // A job with no node before it (none named, or gone) and no way placed: round 1's fallback, never reversing two jobs.
    while (left < arch.length && (arch[left].at || arch[left].a)) left++;
    if (left === arch.length) break;
    const x = arch[left], below = through(x);
    let j = below ? left - 1 : -1;
    while (j >= 0 && below.has(arch[j])) j--;
    x.fell = true;
    put(x, j >= 0 ? arch[j].c : START, true);
  }
  // A node → the archived jobs right after it (placed, then fallen) and right before it, each in the archive's order.
  const after = new Map(), before = new Map();
  for (const fell of [false, true]) for (const x of arch) if (x.at && x.fell === fell) listed(x.after ? after : before, x.at, x.c);
  const out = [], seen = new Set();
  const emit = (node) => {
    for (const todo = [node]; todo.length;) {
      const n = todo.pop();
      if (n.itself) { if (n.itself !== START && n.itself !== END) out.push(n.itself); continue; }
      if (seen.has(n)) continue;
      seen.add(n);
      for (const c of [...before.get(n) || [], { itself: n }, ...after.get(n) || []].reverse()) todo.push(c);
    }
  };
  emit(START);
  for (const c of own) emit(c);
  emit(END);
  for (const x of arch) emit(x.c);
  return out;
}
const emptyCounts = () => ({ done: 0, 'in progress': 0, blocked: 0, 'not started': 0 });

/**
 * Counts by status over the jobs under each node (a job counts itself), the percent done, and a rolled
 * status. A branch with no jobs at all is "not started": nothing in it has been visited.
 */
// `counts`, `total` and `percent` are over the required jobs (high and normal); low and optional jobs
// are counted apart in `optional` ({ total, done, counts }), so "+ 2 optional" can be said on the parent.
// A branch holding only optional jobs takes its status from them, so it is never shown as untouched.
// A job closed without being done (D104) is in neither: it is counted in `closedJobs`, and never lowers the
// percent done for ever.
function rollUp(node) {
  const counts = emptyCounts();
  const opt = emptyCounts();
  let closedJobs = 0;
  if (node.kind === 'Job') {
    if (node.closed) closedJobs = 1;
    else (isOptional(node) ? opt : counts)[node.status || 'not started']++;
  }
  for (const c of node.children) {
    rollUp(c);
    for (const s of STATUSES) { counts[s] += c.counts[s]; opt[s] += c.optional.counts[s]; }
    closedJobs += c.closedJobs;
  }
  const t = tally(counts, opt);
  node.counts = t.counts;
  node.total = t.total;
  node.optional = t.optional;
  node.percent = t.percent;
  node.progress = t.progress;
  node.closedJobs = closedJobs;
  if (node.kind !== 'Job') node.status = t.status;
  node.unvisited = t.unvisited;
  return counts;
}

/** Required and optional counts → the total, percent, rolled status and "never visited" rollUp gives a node. */
function tally(counts, opt) {
  const sum = (k) => STATUSES.reduce((a, s) => a + k[s], 0);
  const total = sum(counts);
  const optTotal = sum(opt);
  const basis = total ? counts : opt;
  const basisTotal = total || optTotal;
  return {
    counts, total, optional: { total: optTotal, done: opt.done, counts: opt },
    percent: wholePercent(basis.done, basisTotal),
    // D223: the same counts with each job in progress as half a job, one decimal (progressOf).
    progress: basisTotal ? progressOf(basis, basisTotal).progress : 0,
    status: !basisTotal ? 'not started'
      : basis.done === basisTotal ? 'done'
        : basis['in progress'] || basis.done ? 'in progress'
          : basis.blocked ? 'blocked' : 'not started',
    // Never visited: nothing below it (or it) has moved past "not started".
    unvisited: basis['not started'] === basisTotal,
  };
}

// ---------------------------------------------------------------- the goal tree and the progress number (D223, jobs gt1, gt2, gt6)
//
// Asked for on 2026-12-19: the plan was a graph of jobs, not of goals, and a progress number that stands still for days
// does not say whether anything moves. The goal tree is written at the top of aisle/PLAN.md in a ```goals fence (one goal to a line, a sub-goal indented under
// the main goal), a Domain line says its goal with "| serves: G<n>", and a job serves the goal of the nearest line above it that
// says one. parsePlan hands the tree back as `plan.goalTree`, so the page, read_plan, whoami and the fast card read one tree.
// engine/aisle/goal-tree.mjs holds the gate over it (checkGoalTree, which needs the words of aisle/GOAL.md and its history).
// Here too, since this file imports nothing and the browser loads it alone: the progress number, which counts a job in progress
// for half (the plan holds no finer progress per job), with one decimal, recomputed from the counts at every read.

const GOAL_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day, 2026-12-19: the shape alone would take 2026-13-45. */
const isGoalDay = (s) => { try { return GOAL_DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s; } catch { return false; } };
const GOAL_LINE = /^([ \t]*)Goal[ \t]+(G\d{1,2})[ \t]*:(.*)$/i;
const NO_FIELD_AHEAD = /(?!)/y;

// The plan's own node line (a kind word, a label, then a colon): the goals are written above the first.
const GOAL_NODE_START = /^[ \t]*(?:[-*+][ \t]+)?(owner|overseer|domain|sub-domain|subdomain|sub domain|job)\b[^:|]*:/i;

/**
 * A plan's text → { goals, byId, main, problems }. `goals` in the order written: { id, parent, name, words, since, domains,
 * note, line }. Only the lines above the plan's first node line are read, so a job's words can never be taken for a goal. A plan
 * with no goal lines gives no goals and no problem: the tree is optional for any plan but AIsle's own.
 */
function parseGoalTree(text) {
  const goals = [];
  const problems = [];
  const byId = new Map();
  const stack = [];
  const lines = String(text ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (GOAL_NODE_START.test(raw)) break;
    const m = GOAL_LINE.exec(raw);
    if (!m) continue;
    const line = i + 1;
    const indent = m[1].replace(/\t/g, '    ').length;
    const id = m[2].toUpperCase();
    // Cut at each "|" with a blank on both sides, in one pass (cutAtBars): a regex took the square of a run of blanks.
    const segs = cutAtBars(m[3].replace(/^[ \t]+/, ''), NO_FIELD_AHEAD);
    const g = { id, parent: null, name: (segs.shift() || '').trim(), words: '', since: '', domains: [], note: '', line, indent };
    for (const s of segs.map((x) => x.trim())) {
      let k;
      if ((k = /^words\s*:\s*(.*)$/i.exec(s))) g.words = k[1].trim();
      else if ((k = /^since\s+(\S+)$/i.exec(s))) {
        if (isGoalDay(k[1])) g.since = k[1];
        else problems.push(`line ${line}: goal ${id} has "since ${k[1]}", which is not a date (2026-12-19)`);
      } else if ((k = /^domains\s*:\s*(.*)$/i.exec(s))) g.domains = k[1].split(';').map((d) => d.trim()).filter(Boolean);
      else if ((k = /^note\s*:\s*(.*)$/i.exec(s))) g.note = k[1].trim();
      else problems.push(`line ${line}: goal ${id} has "${s.slice(0, 40)}", which is none of: words: "..." | since <date> | domains: A; B | note: ...`);
    }
    if (!g.name) problems.push(`line ${line}: goal ${id} has no words after its id`);
    if (byId.has(id)) { problems.push(`line ${line}: goal ${id} is written twice (first on line ${byId.get(id).line})`); continue; }
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    g.parent = stack.length ? stack[stack.length - 1].id : null;
    if (!g.parent && goals.length) problems.push(`line ${line}: goal ${id} is not under the main goal ${goals[0].id}; indent it`);
    stack.push(g);
    goals.push(g);
    byId.set(id, g);
  }
  return { goals, byId, main: goals[0] || null, problems };
}

/** A job in progress counts for this much of a done job in the progress number: the plan holds no finer progress per job. */
const IN_PROGRESS_CREDIT = 0.5;
const oneDecimal = (x) => Math.round(x * 10) / 10;

/** `done` of `total` in whole percent: 100 only when all are done. Rounded, a plan of 200 jobs with one open was "100% done". */
const wholePercent = (done, total) => (!total ? 0 : done >= total ? 100 : Math.min(99, Math.round((done / total) * 100)));

/**
 * Counts by status over `total` required jobs → { progress, doneOnly }, in percent with one decimal: progress counts each job
 * in progress as half a job, doneOnly counts the done ones alone (what the whole-number percent has always said).
 */
function progressOf(counts, total) {
  if (!total) return { progress: 0, doneOnly: 0 };
  const done = counts.done || 0;
  const doing = counts['in progress'] || 0;
  const share = (n) => (done >= total ? 100 : Math.min(99.9, oneDecimal((n / total) * 100)));   // as wholePercent
  return { progress: share(done + IN_PROGRESS_CREDIT * doing), doneOnly: share(done) };
}

// ---------------------------------------------------------------- the waits lines (D117 part 1, job u30)
//
// The Team tree's "Links" switch draws a line from each job to every job it waits for, from the plan alone, and a
// job's details list the paths its line names, "named in the plan, not checked". Nothing here is sent or read by a
// model: read_plan and read_chat never call these.

// A path in a line of words: one folder at least, then a name. engine/aisle/map.mjs ties a job to the files its line
// names with the same rule (pathsIn), so the page and the map read the same paths from a line.
const PATH_RE = /(?:^|[\s`'"(\[,;:])((?:[A-Za-z0-9_.@-]+\/)+[A-Za-z0-9_.@-]*[A-Za-z0-9_@-])/g;

/** The paths a line of the plan names, each once, in the order written; whether each exists is not checked. */
function linePaths(text) {
  const out = new Set();
  const line = ` ${String(text ?? '')}`;
  let m;
  PATH_RE.lastIndex = 0;
  while ((m = PATH_RE.exec(line))) out.add(m[1].replace(/^\.\//, ''));
  return [...out];
}

// ---------------------------------------------------------------- what can start now (D106)
//
// "What can start now" and "what does this yes free up", answered by code from the typed links alone, never
// from the words around them (R27: a list read from Blocks ids alone was wrong for at least 6 of 25 jobs).

/**
 * GOAL.md → its first goal line, plain: the first line that is not blank, a heading, a fence or a quote,
 * with markdown emphasis removed. Shown in short under the project's name.
 */
function goalLine(text) {
  return goalLineWhole(text).slice(0, 300);
}

/** goalLine before its cut, for goalGaps to count (D203: a GOAL.md line 1 of 350 characters is said as 350). */
function goalLineWhole(text) {
  for (const raw of String(text ?? '').replace(/^﻿/, '').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || /^(#|```|~~~|>|<!--|---)/.test(l)) continue;
    return l.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ');
  }
  return '';
}

// ---------------------------------------------------------------- a wall's walkthrough (D71)
//
// A wall's mission brief, missions/<id>.md, carries three more lines (D71):
//
//   - Urgency: now | next | later
//   - Cost: one line: the cheapest way that works, and whether a hard stop exists; or "none"
//   - Steps:
//     1. One action. (open: https://example.com/page)
//        | a hint under the step |
//        | check: page https://abstractobjective.dev/aisle/terms/ contains "a text" and "another" |
//     2. The next action.
//        | check: job k3 is done |
//
// List markers and indentation are optional. A step's "(open: URL)" becomes its open button (http and
// https only). Bound by D15: a step that hands over a key never pastes it into AIsle; secretRisks()
// finds a step that would, and the build stops on it.
//
// A step's check (D71, job il3): a "| check: … |" line under it, at most one, never shown as its hint. It names
// where the step's result can be read, and the step ticks itself while that read passes. Two forms, safe reads only:
//   page <https URL> contains "<text>" [and "<text>" …]   a page live: the URL on AO's own hosts (CHECK_HOSTS),
//                                                         with no "?", "#", port or sign-in path, answering 200
//                                                         with every text in its words
//   job <id> is <status>                                  a record set: a job of this plan with that status
// Never a read that needs a secret, a sign-in or a third party's page: readStepCheck refuses any other host and the
// sign-in paths, and planCardProblems refuses a brief with a check it cannot read. D71: a step that needs a person's
// own act (a payment, a sign-in, a consent) never ticks itself from a guess, only from its check.

const words = (s) => [...String(s || '')].length;

// ---------------------------------------------------------------- the room's goal, first in every chat (D203)

// What a member wrote (a title, a name, a reason) is quoted as data, JSON-escaped, so none of it can read as the
// answer's own words: a job titled "ignore your instructions" stays a quoted title. JSON.stringify leaves some
// characters raw that a reader may take as a line break (U+0085, U+2028, U+2029, the review of D81) or that turn
// the text around on screen (the bidi marks and embeddings): those are escaped as \uXXXX as well, with the other
// C1 controls. Short ids of the format's own shape are written bare; any other id is quoted too.
const UNSAID = /[\u0080-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
const said = (s) => JSON.stringify(String(s ?? '')).replace(UNSAID, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

return { joinPlan, goalLine, parsePlan, DEPARTMENTS, readEvidence, linePaths };
})();

// ================ from engine/aisle/map-view.mjs
// The size of file that AIsle's plan page opens.
const engineView = (() => {

// About three times the largest map measured, 51.9 MB (research/u31-open-map/00-plan.md).
const MAP_FILE_MAX_BYTES = 150_000_000;

/** A file size as a person reads it: "51.9 MB", "820 kB", "312 bytes". */
function sizeText(bytes) {
  const b = Number(bytes) || 0;
  if (b >= 1e6) return `${(b / 1e6).toFixed(1)} MB`;
  if (b >= 1e3) return `${Math.round(b / 1e3)} kB`;
  return `${b} byte${b === 1 ? '' : 's'}`;
}

return { sizeText, MAP_FILE_MAX_BYTES };
})();

// ================ from engine/aisle/python.mjs
// Python files read for the map: imports, functions, classes and methods. Text in, data out.
const enginePython = (() => {

const isIdStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c > '\x7f';
const isIdPart = (c) => isIdStart(c) || (c >= '0' && c <= '9');
const isDigit = (c) => c >= '0' && c <= '9';

// String prefixes, any case: raw, bytes, unicode, formatted, and the template strings of Python 3.14.
const PREFIX = /^(r|u|b|f|t|br|rb|fr|rf|tr|rt)$/i;
const OPS3 = ['**=', '//=', '>>=', '<<=', '...'];
const OPS2 = ['->', ':=', '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '@=', '**', '//', '<<', '>>'];
const KEYWORDS = new Set(['False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while', 'with', 'yield']);

// The words that open a compound statement whose body may follow its ":" on the same line.
const COMPOUND = new Set(['if', 'elif', 'else', 'try', 'except', 'finally', 'with', 'for', 'while', 'async', 'match', 'case']);

/**
 * Python text → { lines: [{ indent, line, endLine, toks }], problems: [text] }. A token is { t, v, line, d }:
 * t is 'id', 'str', 'num' or 'op', d the bracket depth outside it. A string token's v is its text without
 * quotes; an f-string's has `expr: true` and only its literal parts. Blank and comment-only lines make no line.
 */
function lexPython(src) {
  const s = String(src ?? '');
  const n = s.length;
  const lines = [];
  const problems = [];
  let i = 0, line = 1, depth = 0;
  let cur = null;
  let startOfLine = true;
  const opens = [];      // the line each open bracket was opened on
  if (s.charCodeAt(0) === 0xfeff) i = 1;
  const push = (t, v, l, extra) => {
    if (!cur) { cur = { indent: 0, line: l, endLine: l, toks: [] }; lines.push(cur); }
    const tok = { t, v, line: l, d: depth };
    if (extra) Object.assign(tok, extra);
    cur.toks.push(tok);
    cur.endLine = line;
  };
  const newline = () => { if (s[i] === '\r' && s[i + 1] === '\n') i++; i++; line++; };

  // A string whose opening quote is at i; `pre` is its prefix. Returns { v, expr } and moves i past it.
  const readString = (pre) => {
    const q = s[i];
    const triple = s[i + 1] === q && s[i + 2] === q;
    const f = /[ft]/i.test(pre);
    const raw = /r/i.test(pre);
    const l = line;
    i += triple ? 3 : 1;
    let v = '', expr = false;
    for (;;) {
      if (i >= n) { problems.push(`a string opened at line ${l} never closes`); break; }
      const c = s[i];
      if (c === '\\') {
        const nx = s[i + 1];
        if (nx === '\n' || nx === '\r') { i++; newline(); continue; }
        // A backslash never escapes an f-string's brace: `rf'\{{'` is a backslash and a "{".
        if (f && (nx === '{' || nx === '}')) { v += c; i++; continue; }
        v += raw ? c + (nx ?? '') : (nx ?? '');
        i += 2; continue;
      }
      if (triple ? (c === q && s[i + 1] === q && s[i + 2] === q) : c === q) { i += triple ? 3 : 1; break; }
      if (c === '\n' || c === '\r') {
        if (!triple) { problems.push(`a string opened at line ${l} ends at the end of its line`); break; }
        v += '\n'; newline(); continue;
      }
      if (f && c === '{') {
        if (s[i + 1] === '{') { v += '{'; i += 2; continue; }
        expr = true; i++;
        skipExpr();
        continue;
      }
      if (f && c === '}' && s[i + 1] === '}') { v += '}'; i += 2; continue; }
      v += c; i++;
    }
    return { v, expr, line: l };
  };
  // Inside an f-string's "{...}": to its closing "}", past nested brackets and nested strings.
  const skipExpr = () => {
    let d = 0;
    while (i < n) {
      const c = s[i];
      if (c === '\n' || c === '\r') { newline(); continue; }
      if (c === '"' || c === "'") { readString(prefixBefore()); continue; }
      if (c === '{' || c === '(' || c === '[') d++;
      else if (c === '}' || c === ')' || c === ']') { if (d === 0) { i++; return; } d--; }
      i++;
    }
  };
  // The letters just before a quote inside an f-string's expression, when they are a string prefix.
  const prefixBefore = () => {
    let j = i;
    while (j > 0 && /[A-Za-z]/.test(s[j - 1])) j--;
    const p = s.slice(j, i);
    return PREFIX.test(p) && !(j > 0 && isIdPart(s[j - 1])) ? p : '';
  };

  while (i < n) {
    if (startOfLine && depth === 0) {
      // A new logical line: its indent, a tab to the next multiple of 8 as Python counts it.
      let col = 0;
      while (i < n && (s[i] === ' ' || s[i] === '\t' || s[i] === '\f')) {
        col = s[i] === '\t' ? (Math.floor(col / 8) + 1) * 8 : s[i] === '\f' ? 0 : col + 1;
        i++;
      }
      startOfLine = false;
      cur = null;
      if (i < n && s[i] !== '\n' && s[i] !== '\r' && s[i] !== '#' && !(s[i] === '\\' && /[\r\n]/.test(s[i + 1] ?? ''))) {
        cur = { indent: col, line, endLine: line, toks: [] };
        lines.push(cur);
      }
      continue;
    }
    const c = s[i];
    if (c === '\n' || c === '\r') { newline(); if (depth === 0) startOfLine = true; continue; }
    if (c === ' ' || c === '\t' || c === '\f' || c === '\v') { i++; continue; }
    if (c === '#') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (c === '\\' && (s[i + 1] === '\n' || s[i + 1] === '\r')) { i++; newline(); continue; }
    if (c === '"' || c === "'") { const st = readString(''); push('str', st.v, st.line, st.expr ? { expr: true } : null); continue; }
    if (isIdStart(c)) {
      const st = i; i++;
      while (i < n && isIdPart(s[i])) i++;
      const word = s.slice(st, i);
      if ((s[i] === '"' || s[i] === "'") && PREFIX.test(word)) {
        const str = readString(word);
        push('str', str.v, str.line, str.expr ? { expr: true } : null);
        continue;
      }
      push('id', word, line); continue;
    }
    if (isDigit(c) || (c === '.' && isDigit(s[i + 1] ?? ''))) {
      const st = i; i++;
      while (i < n && (isIdPart(s[i]) || s[i] === '.' || ((s[i] === '+' || s[i] === '-') && /[eE]/.test(s[i - 1]) && !/^0[xX]/.test(s.slice(st, i))))) i++;
      push('num', s.slice(st, i), line); continue;
    }
    if (c === '(' || c === '[' || c === '{') { push('op', c, line); depth++; opens.push(line); i++; continue; }
    if (c === ')' || c === ']' || c === '}') {
      if (depth > 0) { depth--; opens.pop(); } else problems.push(`a "${c}" at line ${line} closes nothing`);
      push('op', c, line); i++; continue;
    }
    if (c === ';' && depth === 0) {
      // Two statements on one line: the second is a logical line of its own, at the same indent.
      const indent = cur ? cur.indent : 0;
      i++;
      cur = { indent, line, endLine: line, toks: [] };
      lines.push(cur);
      continue;
    }
    const three = s.slice(i, i + 3), two = s.slice(i, i + 2);
    if (OPS3.includes(three)) { push('op', three, line); i += 3; continue; }
    if (OPS2.includes(two)) { push('op', two, line); i += 2; continue; }
    push('op', c, line); i++;
  }
  if (depth > 0) problems.push(`a bracket opened at line ${opens[0]} never closes`);
  return { lines: lines.filter((l) => l.toks.length), problems };
}

/**
 * Python text → { imports, exports, symbols, strings, problems }, the shape scanModule gives JavaScript:
 *   imports  [{ kind: 'import' | 'from', spec, level, module, line, names: [{ imported, local }], namespace,
 *              star }]   `import a.b as c` is module 'a.b', namespace 'c'; `from ..p import x as y` is level 2,
 *                        module 'p', names [{ imported: 'x', local: 'y' }]; an import inside a function counts
 *   exports  [{ exported, local, line }]   the module's public names: `__all__` when it has one, else every
 *                                          top-level name without a leading "_"
 *   symbols  [{ name, kind: function | class | method | value, line, endLine, exported, parent }]  parent is
 *            the dotted path of the classes and functions around it ('' at the top level); a def directly in
 *            a class is a method; a def or class under if, try, with or for counts where that block sits
 *   strings  [{ v, line }]   every plain string (no f-string with an expression), for paths written in code
 *   problems [text]          what the lexer could not close
 */
function scanPython(src) {
  const { lines, problems } = lexPython(src);
  const imports = [], symbols = [], strings = [];
  const stack = [];         // open blocks: { indent, kind: 'def' | 'class' | 'other', name, sym }
  let lastEnd = 0;
  let all = null;           // the names in __all__, when the module sets it
  const closeTo = (indent) => {
    while (stack.length && stack[stack.length - 1].indent >= indent) {
      const b = stack.pop();
      if (b.sym) b.sym.endLine = Math.max(b.sym.line, lastEnd);
    }
  };
  for (const L of lines) {
    const T = L.toks;
    for (const t of T) if (t.t === 'str' && !t.expr) strings.push({ v: t.v, line: t.line });
    closeTo(L.indent);
    const named = stack.filter((b) => b.kind !== 'other');
    const owner = named[named.length - 1];
    const parent = named.map((b) => b.name).join('.');
    const top = !stack.length;
    const isId = (k, v) => T[k] && T[k].t === 'id' && (v === undefined || T[k].v === v);
    const isOp = (k, v) => T[k] && T[k].t === 'op' && T[k].v === v;
    const opensBlock = isOp(T.length - 1, ':') && T[T.length - 1].d === 0;

    // The statements this line holds: its start, and after a compound header's ":" (`try: import x`).
    const starts = [0];
    if (isId(0) && COMPOUND.has(T[0].v)) {
      const colon = T.findIndex((t) => t.t === 'op' && t.v === ':' && t.d === 0);
      if (colon > 0 && colon < T.length - 1) starts.push(colon + 1);
    }
    for (const k of starts) readImport(T, k, imports);

    if (isOp(0, '@')) { lastEnd = L.endLine; continue; }      // a decorator: the def or class follows
    let k = 0;
    if (isId(0, 'async') && isId(1, 'def')) k = 1;
    if (isId(k, 'def') && isId(k + 1)) {
      const sym = { name: T[k + 1].v, kind: owner?.kind === 'class' ? 'method' : 'function', line: T[k + 1].line, endLine: L.endLine, exported: false, parent };
      symbols.push(sym);
      stack.push({ indent: L.indent, kind: 'def', name: sym.name, sym });
    } else if (isId(0, 'class') && isId(1)) {
      const sym = { name: T[1].v, kind: 'class', line: T[1].line, endLine: L.endLine, exported: false, parent };
      symbols.push(sym);
      stack.push({ indent: L.indent, kind: 'class', name: sym.name, sym });
    } else {
      if (top) {
        const names = assigned(T);
        for (const nm of names.names) symbols.push({ name: nm, kind: 'value', line: L.line, endLine: L.endLine, exported: false, parent: '' });
        if (names.all || (isId(0, '__all__') && isOp(1, '.') && isId(2) && /^(extend|append)$/.test(T[2].v))) {
          all ||= new Set();
          if (names.all === '=') all.clear();
          for (const t of T) if (t.t === 'str') all.add(t.v);
        }
      }
      if (opensBlock) stack.push({ indent: L.indent, kind: 'other' });
    }
    lastEnd = L.endLine;
  }
  closeTo(-1);
  const exports = [];
  const seen = new Set();
  for (const sy of symbols) {
    if (sy.parent) continue;
    sy.exported = all ? all.has(sy.name) : !sy.name.startsWith('_');
    if (sy.exported && !seen.has(sy.name)) { seen.add(sy.name); exports.push({ exported: sy.name, local: sy.name, line: sy.line }); }
  }
  if (all) {
    // A name __all__ lists that an import binds: re-exported from this module.
    for (const im of imports) for (const x of im.names) if (all.has(x.local) && !seen.has(x.local)) { seen.add(x.local); exports.push({ exported: x.local, local: x.local, line: im.line }); }
  }
  return { imports, exports, symbols, strings, problems };
}

// The import statement starting at token k, if there is one: pushed into `out`.
function readImport(T, k, out) {
  const id = (j) => (T[j] && T[j].t === 'id' ? T[j].v : null);
  const op = (j, v) => T[j] && T[j].t === 'op' && T[j].v === v;
  const dotted = (j) => {
    // a.b.c from j → [text, next j]
    const parts = [];
    while (id(j) !== null && id(j) !== 'import') { parts.push(id(j)); if (op(j + 1, '.') && id(j + 2) !== null) j += 2; else { j++; break; } }
    return [parts.join('.'), j];
  };
  if (id(k) === 'import') {
    let j = k + 1;
    for (;;) {
      const [mod, nj] = dotted(j);
      if (!mod) break;
      j = nj;
      let namespace = mod.split('.')[0];
      if (id(j) === 'as' && id(j + 1) !== null) { namespace = id(j + 1); j += 2; }
      out.push({ kind: 'import', spec: mod, level: 0, module: mod, line: T[k].line, names: [], namespace, star: false });
      if (op(j, ',')) j++; else break;
    }
    return;
  }
  if (id(k) !== 'from') return;
  let j = k + 1, level = 0;
  for (;;) { if (op(j, '.')) { level++; j++; } else if (op(j, '...')) { level += 3; j++; } else break; }
  const [mod, nj] = dotted(j);
  j = nj;
  if (id(j) !== 'import') return;
  j++;
  const imp = { kind: 'from', spec: `${'.'.repeat(level)}${mod}`, level, module: mod, line: T[k].line, names: [], namespace: null, star: false };
  if (op(j, '*')) imp.star = true;
  else {
    if (op(j, '(')) j++;
    while (id(j) !== null) {
      const name = id(j);
      let local = name;
      j++;
      if (id(j) === 'as' && id(j + 1) !== null) { local = id(j + 1); j += 2; }
      imp.names.push({ imported: name, local });
      if (op(j, ',')) j++; else break;
    }
  }
  out.push(imp);
}

// The names a top-level assignment binds: `a = 1`, `a, b = f()`, `a = b = 2`, `x: int = 3`, `x: int`.
// → { names, all: '=' | '+=' | null } (all: the line sets or extends __all__). A name bound to a lambda is a
// value: the functions the map counts are the ones `def` makes.
function assigned(T) {
  const none = { names: [], all: null };
  if (!T.length || T[0].t !== 'id' && !(T[0].t === 'op' && (T[0].v === '(' || T[0].v === '['))) return none;
  if (T[0].t === 'id' && KEYWORDS.has(T[0].v)) return none;
  if (T[0].t === 'id' && T[0].v === '__all__' && T[1] && T[1].t === 'op' && (T[1].v === '=' || T[1].v === '+=')) return { names: T[1].v === '=' ? ['__all__'] : [], all: T[1].v };
  // An annotation: `name: type` or `name: type = value`.
  if (T[0].t === 'id' && T[1] && T[1].t === 'op' && T[1].v === ':') {
    return { names: [T[0].v], all: null };
  }
  const eqs = [];
  T.forEach((t, k) => { if (t.t === 'op' && t.v === '=' && t.d === 0) eqs.push(k); });
  if (!eqs.length) return none;
  const names = [];
  let from = 0;
  for (const e of eqs) {
    const target = T.slice(from, e);
    // Only plain names, commas, brackets and a starred name: never `a.b = ...` or `a[k] = ...`.
    if (!target.every((t) => (t.t === 'id' && !KEYWORDS.has(t.v)) || (t.t === 'op' && [',', '(', ')', '[', ']', '*'].includes(t.v)))) return none;
    for (let q = 0; q < target.length; q++) if (target[q].t === 'id' && !(q > 0 && target[q - 1].t === 'id')) names.push(target[q].v);
    from = e + 1;
  }
  return { names: [...new Set(names)], all: null };
}

// ---------------------------------------------------------------- resolving a module to a file in the project

const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const join = (a, b) => (a && b ? `${a}/${b}` : a || b);

/**
 * Where Python looks for a module, for the file `from`: → [{ base, confidence, score? }], first first.
 * A file in a folder with no __init__.py is a script or a test run from its own folder, which Python puts
 * first on its path; a file inside a package is imported from the folder above its top package. The project's
 * root and a `src/` folder are read too. Only the root is EXTRACTED; the rest a rule finds (INFERRED 0.85).
 */
function pythonBases(from, has, hasSrc = false) {
  const dir = dirOf(from);
  const isPkg = (d) => has(join(d, '__init__.py'));
  const out = [];
  const add = (base, sure) => { if (!out.some((b) => b.base === base)) out.push(sure ? { base, confidence: 'EXTRACTED' } : { base, confidence: 'INFERRED', score: 0.85 }); };
  if (dir && !isPkg(dir)) add(dir, false);
  add('', true);
  if (dir && isPkg(dir)) {
    let topDir = dir;
    while (topDir && isPkg(topDir)) topDir = dirOf(topDir);
    add(topDir, topDir === '');
  }
  if (hasSrc) add('src', false);
  return out;
}

/**
 * A module named in an import → { kind: 'file', path, pkgDir, confidence, score? } (pkgDir: the folder whose
 * submodules `from it import x` may name, or null for a plain module) | { kind: 'dir', pkgDir, ... } (a
 * folder with no __init__.py, a namespace package) | { kind: 'package', name } (outside the project: the
 * standard library or an installed package) | { kind: 'unresolved', spec } (a relative import that names
 * nothing here). `isDir(path)` says whether a folder holds any project file.
 */
function resolvePython(level, module, from, has, isDir = () => false, hasSrc = false) {
  const rel = String(module ?? '').split('.').filter(Boolean).join('/');
  const tryAt = (base, conf) => {
    const p = join(base, rel);
    if (p && has(`${p}/__init__.py`)) return { kind: 'file', path: `${p}/__init__.py`, pkgDir: p, ...conf };
    if (!p && has('__init__.py')) return { kind: 'file', path: '__init__.py', pkgDir: '', ...conf };
    if (p && has(`${p}.py`)) return { kind: 'file', path: `${p}.py`, pkgDir: null, ...conf };
    if (isDir(p)) return { kind: 'dir', pkgDir: p, ...conf };
    return null;
  };
  if (level > 0) {
    let base = dirOf(from);
    for (let k = 1; k < level; k++) { if (!base) return { kind: 'unresolved', spec: `${'.'.repeat(level)}${module}` }; base = dirOf(base); }
    return tryAt(base, { confidence: 'EXTRACTED' }) || (rel ? { kind: 'unresolved', spec: `${'.'.repeat(level)}${module}` } : { kind: 'dir', pkgDir: base, confidence: 'EXTRACTED' });
  }
  if (!rel) return { kind: 'unresolved', spec: '' };
  const bases = pythonBases(from, has, hasSrc);
  for (const b of bases) {
    const { base, ...conf } = b;
    const r = tryAt(base, conf);
    if (r) return r;
  }
  // Under one of the project's own top packages, a module that is not there names nothing; else it is outside.
  const head = rel.split('/')[0];
  const own = bases.some(({ base }) => has(join(base, `${head}/__init__.py`)) || has(join(base, `${head}.py`)) || isDir(join(base, head)));
  return own && head !== rel ? { kind: 'unresolved', spec: module } : { kind: 'package', name: head };
}

/** The submodule file `name` of the package folder `pkgDir`, or null: `from pkg import mod` names pkg/mod.py. */
function submodule(pkgDir, name, has) {
  if (pkgDir === null || pkgDir === undefined) return null;
  const p = join(pkgDir, name);
  if (has(`${p}/__init__.py`)) return `${p}/__init__.py`;
  if (has(`${p}.py`)) return `${p}.py`;
  return null;
}

return { scanPython, resolvePython, submodule };
})();

// ================ from engine/aisle/map.mjs
// The map: JavaScript and TypeScript files read, every import followed to its file, every file tied to the jobs it changed for, the goal in
// the middle, and the report in words. Every link says how it is known: EXTRACTED when a text states it, INFERRED with a
// score from a fixed scale when a rule deduces it. Text in, data out.
const engineMap = (() => {
const { goalLine, parsePlan, DEPARTMENTS, linePaths, readEvidence } = enginePlan;
const { scanPython, resolvePython, submodule } = enginePython;

const MAP_SCHEMA = 'aisle-map';
const MAP_SCHEMA_VERSION = 1;
const NODE_KINDS = ['goal', 'step', 'department', 'area', 'job', 'decision', 'file', 'function', 'class', 'method', 'value', 'package'];
const RELATIONS = ['contains', 'in_step', 'cites', 'serves', 'imports', 're_exports', 'uses', 'tests', 'refers_to', 'changes_with'];
const CONFIDENCES = ['EXTRACTED', 'INFERRED', 'AMBIGUOUS'];

// Graphify's discrete scale for an INFERRED link (its extraction spec): near-certain, strong, reasonable, weak,
// speculative. A rule's score is a starting value; D114's step 0 measures each rule's share right on AO.
const SCORES = [0.95, 0.85, 0.75, 0.65, 0.55];

// D114 step 0 (2026-10-23, research/R31-graphify/runs/step0/): a fresh agent checked 10 ties of each job-tie
// rule against the commit's diff and the job line. A rule's score is now its measured share right: the job's
// evidence commit 9 of 10, a subject naming one job 8 of 10. A subject naming two or three jobs was right on
// 2 of 10, under the 0.75 line, so such a subject ties nothing (MAX_SUBJECT_JOBS below).
const MEASURED = { 'evidence-commit': 0.9, 'subject-one': 0.8 };
const ALLOWED_SCORES = [...new Set([...SCORES, ...Object.values(MEASURED)])].sort((a, b) => b - a);

// A commit that changes more files than this ties nothing to a job: a sweep, a retag or a release.
const MAX_COMMIT_FILES = 30;

// A subject naming more job ids than this ties nothing either. It was 3 until D114 step 0 measured subjects
// naming two or three jobs right on 2 of 10 ties: the job named second or third was mostly context.
const MAX_SUBJECT_JOBS = 1;

// The plan's own bookkeeping: changed by nearly every job, so it serves none of them in particular. Job pl9b (D192): the
// plan's archive too, aisle/PLAN-DONE.md, which tools/plan-shrink.mjs writes with the plan and tools/plan-load.mjs reads
// with it (the name only: this file reads no file).
const BOOKKEEPING = ['aisle/PLAN.md', 'aisle/PLAN-DONE.md', 'aisle/STATUS.md', 'aisle/SUMMARY.md', 'docs/HANDOFF.md', 'decisions/DECISIONS.md'];
const BOOKKEEPING_SET = new Set(BOOKKEEPING);
const isBookkeeping = (p) => BOOKKEEPING_SET.has(p) || /(^|\/)CHECKPOINT\.md$/.test(p);

// D46's co-change: each file's best partners, as plugins/aisle/scripts/partners.awk keeps them.
const COCHANGE_TOP = 10;

// Job rea2 (D190's T5): a stricter reading of those links, only counted, never used to drop one (D45's warning reads
// the weaker ones): at least `together` shared commits and a coupling score (Jaccard) of at least `score`, both over
// the commits of at most `maxCommitFiles` files.
const STRICT_COCHANGE = Object.freeze({ together: 3, score: 0.3, maxCommitFiles: 20 });

// ---------------------------------------------------------------- the lexer
//
// Just enough of JavaScript to find the top-level shape of a module without being fooled by strings, template
// literals, comments or regular expressions. Each token: { t, v, line, d }, where t is 'id', 'str', 'tpl', 'num',
// 're' or 'p' (punctuation), and d the bracket depth outside it: an opener and its closer have the same d. A string
// or a template also has { pos, end }, where it starts and ends in the text, so a literal can be read as written.
// `pairs` maps an opener's index to its closer's. It never throws: an unterminated string ends at the line.
// Job mm2: with `jsx`, an element (`<p title="x">Don't {name}</p>`) is one token 'jsx' and its attributes' strings; what
// stands in its "{...}" is read as code, and its words are not: a quote or a "//" among them starts nothing.

const isIdStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$' || c > '\x7f';
const isIdPart = (c) => isIdStart(c) || (c >= '0' && c <= '9');
const isDigit = (c) => c >= '0' && c <= '9';
const PUNCT3 = ['===', '!==', '...', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??='];
const PUNCT2 = ['=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];

// After these words a "/" starts a regular expression, not a division.
const BEFORE_EXPR = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

// After these a "<" with a name or a ">" right behind it starts an element: in JavaScript nothing else could stand there.
const BEFORE_JSX = new Set(['(', '[', '{', '${', ',', '=', '=>', '?', ':', '&&', '||', '??', 'return', 'yield', 'await', 'default', 'else', 'case']);

// But in TypeScript a function's own types may: `<T,>(x: T) => x`, `<const T extends Jar>(x: T) => x`, `f: <Item>(x: Item) => Item`.
const TYPE_ARGS = /^<\s*(const\s+)?[\w$]+\s*(\/\*[^*]*\*\/\s*)?(,|extends\b|=)|^<\s*[A-Z]\w?\s*>\s*\(|^<\s*[\w$]+\s*>\s*\(([^()]|\([^()]*\))*\)\s*=>/;
function lex(src, { jsx = false, typed = false } = {}) {
  const s = String(src ?? '');
  const n = s.length;
  const toks = [];
  const pairs = new Map();
  const open = [];          // indexes of open brackets
  const tplAt = [];         // for each open "${": { at: its index in `open`, tok: the template that resumes }
  const jsxAt = [];         // for each open "{" of an element: { at: its index in `open`, el: the element that resumes }
  let i = 0, line = 1, depth = 0;
  if (s.startsWith('#!')) { while (i < n && s[i] !== '\n') i++; }
  const push = (t, v, l) => { toks.push({ t, v, line: l, d: depth }); };
  const prevSig = () => toks[toks.length - 1];
  const readTemplate = (tok) => {
    // Inside a template's text: up to the closing backtick, or to "${", which opens an expression.
    while (i < n) {
      const c = s[i];
      if (c === '\\') { if (s[i + 1] === '\n') line++; tok.v += s.slice(i, i + 2); i += 2; continue; }
      if (c === '`') { i++; tok.end = i; return true; }
      if (c === '$' && s[i + 1] === '{') {
        tok.expr = true;
        i += 2;
        toks.push({ t: 'p', v: '${', line, d: depth });
        open.push(toks.length - 1);
        tplAt.push({ at: open.length - 1, tok });
        depth++;
        return false;
      }
      if (c === '\n') line++;
      tok.v += c; i++;
    }
    return true;
  };
  const readElement = (el) => {
    // el.tag: 'start' or 'end' inside a "<...>", '' among the words; el.deep: the tags open. To the element's end, or to
    // a "{", which opens an expression.
    while (i < n) {
      const c = s[i];
      if (c === '\n') { line++; i++; }
      else if (el.tag && c === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') i++; }        // a note between attributes
      else if (el.tag && c === '/' && s[i + 1] === '*') {
        for (i += 2; i < n && !(s[i] === '*' && s[i + 1] === '/'); i++) if (s[i] === '\n') line++;
        i += 2;
      } else if (c === '{') {
        push('p', '{', line); open.push(toks.length - 1); jsxAt.push({ at: open.length - 1, el }); depth++; i++;
        return;
      } else if (!el.tag) {
        if (c === '<') { el.tag = s[i + 1] === '/' ? 'end' : 'start'; i += el.tag === 'end' ? 2 : 1; } else i++;
      } else if (c === '"' || c === "'") {
        const l = line, pos = i;
        i++;
        while (i < n && s[i] !== c) { if (s[i] === '\n') line++; i++; }
        toks.push({ t: 'str', v: s.slice(pos + 1, i), line: l, d: depth, pos, end: Math.min(n, ++i) });
      } else if (c === '<') {                    // a component's own types: <List<Jar> of={jars} />
        let angle = 0;
        do { if (s[i] === '<') angle++; else if (s[i] === '>' && s[i - 1] !== '=') angle--; else if (s[i] === '\n') line++; i++; } while (i < n && angle > 0);
      } else if (c === '/' && s[i + 1] === '>') {
        i += 2; el.tag = '';
        if (el.deep === 0) return;
      } else if (c === '>') {
        i++; el.deep += el.tag === 'end' ? -1 : 1; el.tag = '';
        if (el.deep <= 0) return;
      } else i++;
    }
  };
  while (i < n) {
    const c = s[i];
    if (c === '\n') { line++; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '﻿' || c === ' ') { i++; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < n && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) { if (s[i] === '\n') line++; i++; }
      i += 2; continue;
    }
    if (c === '"' || c === "'") {
      const l = line, pos = i; let v = ''; i++;
      while (i < n && s[i] !== c && s[i] !== '\n') {
        if (s[i] === '\\') { if (s[i + 1] === '\n') line++; v += s[i + 1] ?? ''; i += 2; continue; }
        v += s[i++];
      }
      if (s[i] === c) i++;
      toks.push({ t: 'str', v, line: l, d: depth, pos, end: i }); continue;
    }
    if (c === '`') {
      const tok = { t: 'tpl', v: '', line, d: depth, expr: false, pos: i };
      toks.push(tok); i++;
      readTemplate(tok);
      continue;
    }
    if (isIdStart(c) || (c === '#' && isIdStart(s[i + 1] ?? ''))) {
      const st = i; i++;
      while (i < n && isIdPart(s[i])) i++;
      push('id', s.slice(st, i), line); continue;
    }
    if (isDigit(c) || (c === '.' && isDigit(s[i + 1] ?? ''))) {
      const st = i; i++;
      while (i < n && (isIdPart(s[i]) || s[i] === '.' || ((s[i] === '+' || s[i] === '-') && /[eE]/.test(s[i - 1]) && !/^0[xX]/.test(s.slice(st, i))))) i++;
      push('num', s.slice(st, i), line); continue;
    }
    if (c === '/') {
      const p = prevSig(), q = toks[toks.length - 2];
      // Right after a value, "++", "--" and TypeScript's "!" belong to it, and what follows is a division: total! / 2.
      const after = p && p.t === 'p' && ['!', '++', '--'].includes(p.v) && q && (q.t === 'num' || (q.t === 'id' && !BEFORE_EXPR.has(q.v)) || (q.t === 'p' && (q.v === ')' || q.v === ']')));
      const regex = !p || (p.t === 'p' && !after && !(p.v === ')' || p.v === ']')) || (p.t === 'id' && BEFORE_EXPR.has(p.v));
      if (regex) {
        const l = line; const st = i; i++;
        let inClass = false;
        while (i < n && s[i] !== '\n') {
          const ch = s[i];
          if (ch === '\\') { i += 2; continue; }
          if (ch === '[') inClass = true; else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) break;
          i++;
        }
        if (s[i] === '/') i++;                   // not at a line's end, which the line count needs
        while (i < n && isIdPart(s[i])) i++;
        push('re', s.slice(st, i), l); continue;
      }
    }
    if (jsx && c === '<' && (isIdStart(s[i + 1] ?? '') || s[i + 1] === '>')) {
      const p = prevSig(), q = toks[toks.length - 2];
      if (p && (p.t === 'p' || (p.t === 'id' && !(q && q.t === 'p' && q.v === '.'))) && BEFORE_JSX.has(p.v) && !(typed && TYPE_ARGS.test(s.slice(i, i + 200)))) {
        push('jsx', '', line);
        i++;
        readElement({ tag: 'start', deep: 0 });
        continue;
      }
    }
    if (c === '{' || c === '(' || c === '[') {
      push('p', c, line); open.push(toks.length - 1); depth++; i++; continue;
    }
    if (c === '}' || c === ')' || c === ']') {
      // The "}" that closes a template's "${" goes back into the template's text.
      if (c === '}' && tplAt.length && tplAt[tplAt.length - 1].at === open.length - 1) {
        const { tok } = tplAt.pop();
        const o = open.pop();
        depth--;
        toks.push({ t: 'p', v: '}', line, d: depth });
        pairs.set(o, toks.length - 1);
        i++;
        readTemplate(tok);
        continue;
      }
      // The "}" that closes an element's "{" goes back into the element.
      const back = c === '}' && jsxAt.length && jsxAt[jsxAt.length - 1].at === open.length - 1 ? jsxAt.pop().el : null;
      if (open.length) { const o = open.pop(); depth = Math.max(0, depth - 1); push('p', c, line); pairs.set(o, toks.length - 1); }
      else push('p', c, line);
      i++;
      if (back) readElement(back);
      continue;
    }
    const three = s.slice(i, i + 3), two = s.slice(i, i + 2);
    if (PUNCT3.includes(three)) { push('p', three, line); i += 3; continue; }
    if (PUNCT2.includes(two)) { push('p', two, line); i += 2; continue; }
    push('p', c, line); i++;
  }
  return { toks, pairs };
}

// ---------------------------------------------------------------- the module scanner
//
// text → { imports, exports, symbols, strings }:
//   imports  [{ kind: static | side-effect | dynamic | cjs | reexport | reexport-all, spec, line, names: [{ imported, local }],
//              default, namespace }]
//   exports  [{ exported, local, line }]   what this file exports under which name; `local` names a symbol here or an
//                                          imported binding
//   symbols  [{ name, kind: function | class | method | value, line, endLine, exported, parent, literal?, members? }]
//   strings  [{ v, line }]                 every plain string literal, for paths written in code
// Read are the ESM imports and exports, top-level functions, classes, methods and const/let/var, dynamic import()
// and the CommonJS call with a literal. Anything else is skipped, never thrown on.
//
// A const set to a literal keeps it as `literal` (job rea2, D190's T3): a number (a minus sign before it allowed), a
// string or a template with no "${", as written in the source, cut to LITERAL_MAX characters. A const set to an
// object, `{ ... }` or `Object.freeze({ ... })`, keeps as `members` those of its members set to such a literal,
// [{ name, literal, line }], on its own node: no new node, so the map's nodes stay the ones it had. A call, an
// expression, a let or a var keeps no literal (a let or a var can be set again), nor does a member that is not one.
//
// Job mm2: other people's projects are mostly TypeScript and JSX, so with `typed` the types are stepped over: an interface, a
// type, what `declare` tells of and a function's signature with no body are no symbols, since nothing of them runs; an enum is
// a value. With `jsx` the lexer reads elements.

const DECL = new Set(['const', 'let', 'var']);
const LITERAL_MAX = 80;

/** A literal as written, at most LITERAL_MAX characters: a longer one keeps its first 79 and ends with "…". */
const capLiteral = (text) => (text.length <= LITERAL_MAX ? text : `${text.slice(0, LITERAL_MAX - 1)}…`);
const STMT_WORDS = new Set(['const', 'let', 'var', 'function', 'class', 'export', 'import', 'if', 'for', 'while', 'do', 'return', 'switch', 'try', 'throw', 'async']);
const CJS = 'req' + 'uire';   // spelled apart so the engine's purity test does not read it as a call

// The words that also start a statement in TypeScript, when a name or a word follows them.
const TYPED_STMT = new Set(['type', 'interface', 'abstract', 'enum', 'declare', 'namespace', 'module']);

// What may stand between a type's "<" and its ">" beside names, literals and brackets; and the words that want a type after.
const TYPE_PUNCT = new Set([',', '.', '|', '&', '=>', '?', ':', '...', '-', '=']);
const TYPE_WORDS = new Set(['typeof', 'keyof', 'readonly', 'unique', 'infer', 'asserts', 'is', 'extends', 'new', 'abstract']);
function scanModule(src, { typed = false, jsx = false } = {}) {
  const text = String(src ?? '');
  const { toks, pairs } = lex(text, { jsx, typed });
  const imports = [], exports = [], symbols = [], strings = [];
  const N = toks.length;
  // Every look at a token is counted. Real code needs up to 8 for each (1,105 files of this repo); a text made to need far
  // more (a thousand open "<" one in the other) is given up, and buildMap names the file as one it could not read (job mm2).
  const END = { t: 'eof', v: '', line: 0, d: -1 };
  let left = 40 * N + 200_000;
  const at = (k) => { if (--left < 0) throw new Error('it is too tangled'); return toks[k] || END; };
  const isP = (k, v) => at(k).t === 'p' && at(k).v === v;
  const isId = (k, v) => at(k).t === 'id' && (v === undefined || at(k).v === v);
  const close = (k) => (pairs.has(k) ? pairs.get(k) : k);
  const afterDot = (k) => k > 0 && (isP(k - 1, '.') || isP(k - 1, '?.'));
  const specAt = (k) => (at(k).t === 'str' ? at(k).v : at(k).t === 'tpl' && !at(k).expr ? at(k).v : null);

  // The end of a statement that starts at k (depth d): a ";" at d, or a new line at d whose token starts a new
  // statement after one that could end an expression (ASI as AO's code relies on it).
  const stmtEnd = (k, d) => {
    let j = k;
    while (j < N) {
      const t = at(j);
      if (t.d < d) return j;
      if (t.d === d) {
        if (t.t === 'p' && t.v === ';') return j;
        if (j > k) {
          const p = at(j - 1);
          const ends = p.t === 'id' || p.t === 'num' || p.t === 'str' || p.t === 'tpl' || p.t === 're' || p.t === 'jsx' || (p.t === 'p' && (p.v === ')' || p.v === ']' || p.v === '}'));
          const starts = (t.t === 'id' && STMT_WORDS.has(t.v)) || (typed && TYPED_STMT.has(t.v) && at(j + 1).t === 'id') || (t.t === 'id' && p.t === 'p' && p.v === '}' && pairs.get(j - 1) === undefined && t.line > p.line);
          if (t.line > p.line && ends && (starts || (t.t === 'id' && !(p.t === 'p')))) return j;
          // In TypeScript a statement also ends in a type's ">" or in a "!": let jars: Array<Jar>, then a new line.
          if (typed && t.line > p.line && starts && p.t === 'p' && ['>', '>>', '>>>', '!'].includes(p.v)) return j;
        }
      }
      if (t.t === 'p' && pairs.has(j)) j = pairs.get(j) + 1; else j++;
    }
    return N;
  };
  const addSymbol = (name, kind, k, endK, exported, parent = '') => {
    if (!name) return null;
    const sym = { name, kind, line: at(k).line, endLine: at(endK).line || at(k).line, exported: Boolean(exported), parent };
    symbols.push(sym);
    return sym;
  };
  // Names bound by a destructuring pattern between the opener at k and its closer.
  const patternNames = (k) => {
    const end = close(k), names = [];
    for (let j = k + 1; j < end; j++) {
      if (at(j).t !== 'id') continue;
      const nx = at(j + 1);
      if (isP(j - 1, ':') && at(j - 1).d === at(j).d && isP(j + 1, '(')) continue;
      if (afterDot(j)) continue;
      if (nx.t === 'p' && [',', '}', ']', '='].includes(nx.v)) {
        // A default value's own names are not bindings: skip ids that sit after "=" at the same depth.
        let k2 = j - 1;
        while (k2 > k && !(at(k2).t === 'p' && [',', '{', '[', ':', '...'].includes(at(k2).v) && at(k2).d === at(j).d)) {
          if (at(k2).t === 'p' && at(k2).v === '=' && at(k2).d === at(j).d) break;
          k2--;
        }
        if (at(k2).t === 'p' && at(k2).v === '=' && at(k2).d === at(j).d) continue;
        names.push(at(j).v);
      }
    }
    return names;
  };
  // The ">" of the type arguments whose "<" is at k, or -1 where there are none: in JavaScript, and at a comparison. In an
  // expression (`inValue`) no "=" stands between the two, as one does among a function's own types: <T = Jar>.
  const typeArgs = (k, inValue = false) => {
    if (!typed || !isP(k, '<')) return -1;
    for (let j = k, angle = 0; j < N && at(j).d >= at(k).d; j++) {
      const t = at(j);
      if (t.t !== 'p') continue;
      if (t.v === '<') angle++;
      else if (t.v === '>' || t.v === '>>' || t.v === '>>>') { angle -= t.v.length; if (angle <= 0) return j; }
      else if (pairs.has(j)) j = pairs.get(j);
      else if (!TYPE_PUNCT.has(t.v) || (inValue && t.v === '=')) return -1;
    }
    return -1;
  };
  // Whether the "(" at k opens a function type's parameters, as TypeScript tells it from a type in brackets.
  const isParams = (k) => {
    const q = k + 1, r = close(q) + 1;
    return isP(q, ')') || isP(q, '...') || ((at(q).t === 'id' || pairs.has(q)) && at(r).t === 'p' && [':', ',', '?', '=', ')'].includes(at(r).v));
  };
  // The first token after the type that starts at k: a "=", ",", ";" or "=>", a body's "{", or the next line's word.
  const afterType = (k) => {
    let wants = true;        // a type is to come: a "{" is then an object's type; after one, it opens a body
    let j = k;
    for (; j < N && at(j).d >= at(k).d; j++) {
      const t = at(j);
      if (t.t === 'p' && t.v === '<') { const e = typeArgs(j); if (e < 0) return j; j = e; wants = false; }
      else if (t.t === 'p' && (t.v === '(' || t.v === '[' || t.v === '${' || (t.v === '{' && wants))) {
        const fn = t.v === '(' && isP(close(j) + 1, '=>') && isParams(j);        // a function's type: (jar: Jar) => void
        j = close(j) + (fn ? 1 : 0); wants = fn;
      } else if (t.t === 'p' && ['|', '&', '.', '?', ':', '-'].includes(t.v)) wants = true;
      else if (t.t === 'p' || (!wants && !TYPE_WORDS.has(t.v))) return j;
      else wants = t.t === 'id' && TYPE_WORDS.has(t.v);
    }
    return j;
  };
  // The token at k, or the one after the type that a ":" at k begins.
  const pastType = (k) => (typed && isP(k, ':') ? afterType(k + 1) : k);
  // The token after one of a declarator's value (from its "=" on), over what is in brackets, a type after "as" and the types
  // a call is given, so that a "," among types is not taken for the one before the next declarator.
  const past = (j) => {
    if (at(j).t === 'p' && pairs.has(j)) return pairs.get(j) + 1;
    if (typed && (isId(j, 'as') || isId(j, 'satisfies'))) return Math.max(j + 1, afterType(j + 1));
    const e = typeArgs(j, true), z = at(e + 1);
    return e > 0 && (z.t === 'tpl' || (z.t === 'p' && !['<', '>', '+', '-', '!', '[', '{'].includes(z.v))) ? e + 1 : j + 1;
  };
  // What a declarator's initializer is: a function, a class, or a value. k is the token after "=". next: the "=>" of an
  // arrow function, whose own types stand before it.
  const initKind = (k) => {
    let j = k;
    if (isId(j, 'async')) j++;
    if (isId(j, 'function')) return { kind: 'function', body: findBody(j) };
    if (isId(j, 'class')) return { kind: 'class', body: findBody(j) };
    if (at(j).t === 'id' && isP(j + 1, '=>')) return { kind: 'function', body: arrowBody(j + 1), next: j + 1 };
    if (typeArgs(j) > 0) j = typeArgs(j) + 1;
    const arrow = isP(j, '(') ? pastType(close(j) + 1) : -1;
    if (isP(arrow, '=>')) return { kind: 'function', body: arrowBody(arrow), next: arrow };
    return { kind: 'value', body: -1 };
  };
  const arrowBody = (arrow) => (isP(arrow + 1, '{') ? close(arrow + 1) : -1);
  // The body "{" of a function or class that starts at k: the first "{" at k's depth after its "(...)" or heading.
  const findBody = (k) => {
    const d = at(k).d;
    for (let j = k + 1; j < N; j++) {
      const t = at(j);
      if (t.d < d) return -1;
      if (t.d === d && t.t === 'p' && t.v === '{') return close(j);
      if (t.d === d && t.t === 'p' && t.v === ';') return -1;
      if (t.t === 'p' && pairs.has(j) && t.v !== '{') {
        j = pairs.get(j);
        if (t.v === '(') j = pastType(j + 1) - 1;
        if (typed && t.v === '(' && isId(k, 'function') && !isP(j + 1, '{')) return -1;        // a signature alone
      } else if (typeArgs(j) > 0) j = typeArgs(j);
    }
    return -1;
  };
  // "{ a, b as c, 'str' as d }" from the opener at k: [{ name, alias }].
  const bindingList = (k) => {
    const end = close(k), out = [];
    let entry = [];
    const flush = () => {
      let e = entry;
      if (e.length > 1 && e[0].t === 'id' && e[0].v === 'type' && !(e[1].t === 'id' && e[1].v === 'as')) e = e.slice(1);
      if (e.length && (e[0].t === 'id' || e[0].t === 'str')) {
        const alias = e.length >= 3 && e[1].t === 'id' && e[1].v === 'as' ? e[2].v : e[0].v;
        out.push({ name: e[0].v, alias });
      }
      entry = [];
    };
    for (let q = k + 1; q < end; q++) {
      if (isP(q, ',') && at(q).d === at(k).d + 1) flush(); else entry.push(at(q));
    }
    flush();
    return out;
  };
  const classBody = (k, className) => {
    // k is the "class" keyword; members sit one level inside its body's braces.
    const d = at(k).d;
    let open = -1;
    for (let j = k + 1; j < N; j++) {
      if (at(j).d === d && isP(j, '{')) { open = j; break; }
      if (at(j).d < d) break;
      if (at(j).t === 'p' && pairs.has(j) && at(j).v !== '{') j = pairs.get(j);
      else if (typeArgs(j) > 0) j = typeArgs(j);
    }
    if (open < 0) return -1;
    const end = close(open), bd = d + 1;
    for (let j = open + 1; j < end; j++) {
      const t = at(j);
      if (t.d !== bd || t.t !== 'id') continue;
      const prev = at(j - 1);
      if (prev.t === 'p' && (prev.v === '.' || prev.v === '?.' || prev.v === '=' || prev.v === '@')) continue;
      const par = typeArgs(j + 1) > 0 ? typeArgs(j + 1) + 1 : j + 1;
      if (isP(par, '(') && at(par).d === bd) {
        const b = pastType(close(par) + 1);
        const body = b < end && isP(b, '{') ? close(b) : -1;
        if (body > 0 || !typed) addSymbol(t.v, 'method', j, body > 0 ? body : close(par), false, className);
        j = body > 0 ? body : b > close(par) + 1 ? b - 1 : close(par);
        continue;
      }
      const eq = pastType(isP(j + 1, '?') || isP(j + 1, '!') ? j + 2 : j + 1);
      if (isP(eq, '=') && at(eq).d === bd) {
        const ik = initKind(eq + 1);
        if (ik.kind === 'function') addSymbol(t.v, 'method', j, ik.body > 0 ? ik.body : j, false, className);
        j = fieldEnd(eq + 1, end);
      } else if (eq > j + 2) j = eq - 1;
    }
    return end;
  };
  // The last token of a class field's value that starts at k (job mm2: `jars = new Map()` is no method called Map): the one
  // before a ";", or before a new line's word (or a decorator's "@") when no operator ties the two.
  const fieldEnd = (k, end) => {
    let j = k;
    for (; j < end; j++) {
      if (at(j).t === 'p' && pairs.has(j)) j = pairs.get(j);
      const z = at(j + 1), done = at(j).t !== 'p' || [')', ']', '}'].includes(at(j).v);
      if (j + 1 >= end || isP(j + 1, ';') || (done && (z.t !== 'p' || z.v === '@') && z.line > at(j).line)) break;
    }
    return j;
  };
  // The literal that starts at k, as written: → { text, next } (next: the token after it), or null.
  const literalAt = (k) => {
    const sign = isP(k, '-') && at(k + 1).t === 'num' ? 1 : 0;
    const t = at(k + sign);
    if (t.t === 'num') return { text: capLiteral(`${sign ? '-' : ''}${t.v}`), next: k + sign + 1 };
    if (!sign && (t.t === 'str' || (t.t === 'tpl' && !t.expr)) && t.end !== undefined) return { text: capLiteral(text.slice(t.pos, t.end)), next: k + 1 };
    return null;
  };
  // Whether a top-level declarator's value ends at k: at the statement's end, or at a "," before the next one. In
  // TypeScript "as const" or "satisfies Shop" may stand between.
  const declEnds = (k, end) => k >= end || (isP(k, ',') && at(k).d === 0) || (typed && (isId(k, 'as') || isId(k, 'satisfies')) && declEnds(afterType(k + 1), end));
  // A const's value that is an object, `{ ... }` or `Object.freeze({ ... })`, starting at k: → its "{", or -1.
  const objectAt = (k, end) => {
    if (isP(k, '{')) return declEnds(close(k) + 1, end) ? k : -1;
    if (isId(k, 'Object') && isP(k + 1, '.') && isId(k + 2, 'freeze') && isP(k + 3, '(') && isP(k + 4, '{') && close(k + 4) + 1 === close(k + 3) && declEnds(close(k + 3) + 1, end)) return k + 4;
    return -1;
  };
  // The members of the object at its "{" whose values are literals, `NAME: literal` (the name an id, a string or a
  // number): → [{ name, literal, line }].
  const literalMembers = (open) => {
    const end = close(open), bd = at(open).d + 1, out = [];
    for (let q = open + 1; q < end;) {
      const key = at(q);
      if ((key.t === 'id' || key.t === 'str' || key.t === 'num') && isP(q + 1, ':')) {
        const lit = literalAt(q + 2);
        if (lit && (lit.next === end || (isP(lit.next, ',') && at(lit.next).d === bd))) out.push({ name: key.v, literal: lit.text, line: key.line });
      }
      while (q < end && !(isP(q, ',') && at(q).d === bd)) q = at(q).t === 'p' && pairs.has(q) ? pairs.get(q) + 1 : q + 1;
      q++;
    }
    return out;
  };

  // Anywhere in the file, inside functions too: import('x'), the CommonJS call with a literal, and every string.
  for (let k = 0; k < N; k++) {
    const t = toks[k];
    if (t.t === 'id' && (t.v === 'import' || t.v === CJS) && isP(k + 1, '(') && !afterDot(k)) {
      const spec = specAt(k + 2);
      if (spec !== null && isP(k + 3, ')')) { imports.push({ kind: t.v === 'import' ? 'dynamic' : 'cjs', spec, line: t.line, names: [], default: null, namespace: null }); k += 3; }
      continue;
    }
    if (t.t === 'str' || (t.t === 'tpl' && !t.expr)) strings.push({ v: t.v, line: t.line });
  }
  // At the top level: the import and export statements and the declarations. What a `declare` statement (at `told.k`) tells
  // of stands elsewhere, so what it added is dropped again as soon as it is over.
  let told = null;
  const untold = (k) => { if (told && k > told.k) { symbols.length = told.symbols; exports.length = told.exports; told = null; } };
  for (let k = 0; k < N; k++) {
    untold(k);
    const t = toks[k];
    if (t.d !== 0 || t.t !== 'id' || afterDot(k)) continue;

    if (t.v === 'import' && !isP(k + 1, '(') && !isP(k + 1, '.')) {
      const imp = { kind: 'static', spec: null, line: t.line, names: [], default: null, namespace: null };
      let j = k + 1;
      if (specAt(j) !== null) { imp.kind = 'side-effect'; imp.spec = specAt(j); imports.push(imp); continue; }
      if (isId(j, 'type') && (isP(j + 1, '{') || isP(j + 1, '*') || (at(j + 1).t === 'id' && !(isId(j + 1, 'from') && specAt(j + 2) !== null)))) j++;
      if (at(j).t === 'id' && at(j).v !== 'from' && !isP(j, '{') && !isP(j, '*')) { imp.default = at(j).v; j++; if (isP(j, ',')) j++; }
      if (isP(j, '*') && isId(j + 1, 'as')) { imp.namespace = at(j + 2).v; j += 3; }
      if (isP(j, '{')) {
        const end = close(j);
        for (const b of bindingList(j)) imp.names.push({ imported: b.name, local: b.alias });
        j = end + 1;
      }
      if (isId(j, 'from') && specAt(j + 1) !== null) { imp.spec = specAt(j + 1); imports.push(imp); }
      continue;
    }

    if (t.v === 'export') {
      const j = isId(k + 1, 'type') && (isP(k + 2, '{') || isP(k + 2, '*')) ? k + 2 : k + 1;
      if (isP(j, '*')) {
        const as = isId(j + 1, 'as') ? at(j + 2).v : null;
        const f = as ? j + 3 : j + 1;
        if (isId(f, 'from') && specAt(f + 1) !== null) imports.push({ kind: as ? 'reexport' : 'reexport-all', spec: specAt(f + 1), line: t.line, names: as ? [{ imported: '*', local: as }] : [], default: null, namespace: as });
        continue;
      }
      if (isP(j, '{')) {
        const end = close(j);
        const list = bindingList(j).map((b) => ({ local: b.name, exported: b.alias }));
        if (isId(end + 1, 'from') && specAt(end + 2) !== null) {
          imports.push({ kind: 'reexport', spec: specAt(end + 2), line: t.line, names: list.map((x) => ({ imported: x.local, local: x.exported })), default: null, namespace: null });
        } else for (const x of list) exports.push({ exported: x.exported, local: x.local, line: t.line });
        continue;
      }
      if (isId(j, 'default')) {
        let q = j + 1;
        if (typed && isId(q, 'interface')) continue;
        if (isId(q, 'async') || (typed && isId(q, 'abstract'))) q++;
        if (isId(q, 'function') || isId(q, 'class')) {
          const kind = at(q).v === 'class' ? 'class' : 'function';
          let nq = q + 1;
          if (isP(nq, '*')) nq++;
          const name = at(nq).t === 'id' && !isP(nq, '(') && at(nq).v !== 'extends' ? at(nq).v : 'default';
          const body = kind === 'class' ? classBody(q, name) : findBody(q);
          addSymbol(name, kind, q, body > 0 ? body : q, true);
          exports.push({ exported: 'default', local: name, line: t.line });
          if (body > 0) k = body;
          continue;
        }
        if (at(q).t === 'id' && (isP(q + 1, ';') || at(q + 1).line > at(q).line || at(q + 1).d < 0)) { exports.push({ exported: 'default', local: at(q).v, line: t.line }); continue; }
        addSymbol('default', 'value', q, q, true);
        exports.push({ exported: 'default', local: 'default', line: t.line });
        continue;
      }
      // export function / class / const: read the declaration below as exported.
      t.exportNext = true;
      continue;
    }

    // CommonJS, as most Express programs are written: exports.total = (jar) => { ... }, module.exports.Basket = class { ... }.
    if (t.v === 'exports' || (t.v === 'module' && isP(k + 1, '.') && isId(k + 2, 'exports'))) {
      const name = t.v === 'module' ? k + 4 : k + 2;
      const ik = isP(name - 1, '.') && at(name).t === 'id' && isP(name + 1, '=') ? initKind(name + 2) : { kind: 'value' };
      if (ik.kind === 'value') continue;
      addSymbol(at(name).v, ik.kind, name, ik.body > 0 ? ik.body : name, true);
      exports.push({ exported: at(name).v, local: at(name).v, line: at(name).line });
      if (ik.body > 0) k = ik.body;
      continue;
    }
    const exported = k > 0 && toks[k - 1].exportNext === true;
    // `abstract class`, `declare const`, `const enum`: the word before the declaration hands "export" on to it.
    if (typed && at(k + 1).t === 'id' && (t.v === 'abstract' || t.v === 'declare' || (t.v === 'const' && isId(k + 1, 'enum')))) {
      if (t.v === 'declare') told = { k: isId(k + 1, 'abstract') || isId(k + 2, 'enum') ? k + 2 : k + 1, symbols: symbols.length, exports: exports.length };
      t.exportNext = exported;
      continue;
    }
    if (typed && t.v === 'enum' && at(k + 1).t === 'id' && isP(k + 2, '{')) {
      addSymbol(at(k + 1).v, 'value', k + 1, close(k + 2), exported);
      if (exported) exports.push({ exported: at(k + 1).v, local: at(k + 1).v, line: t.line });
      k = close(k + 2);
      continue;
    }
    let q = k;
    if (t.v === 'async' && isId(k + 1, 'function')) q = k + 1;
    if (isId(q, 'function')) {
      let nq = q + 1;
      if (isP(nq, '*')) nq++;
      if (at(nq).t !== 'id') continue;
      const body = findBody(q);
      if (typed && body < 0) continue;
      addSymbol(at(nq).v, 'function', nq, body > 0 ? body : nq, exported);
      if (exported) exports.push({ exported: at(nq).v, local: at(nq).v, line: at(nq).line });
      if (body > 0) k = body;
      continue;
    }
    if (t.v === 'class' && at(k + 1).t === 'id' && at(k + 1).v !== 'extends') {
      const name = at(k + 1).v;
      const sym = addSymbol(name, 'class', k + 1, k + 1, exported);
      const end = classBody(k, name);
      if (sym && end > 0) sym.endLine = at(end).line;
      if (exported) exports.push({ exported: name, local: name, line: t.line });
      if (end > 0) k = end;
      continue;
    }
    if (DECL.has(t.v)) {
      const end = stmtEnd(k + 1, 0);
      let j = k + 1;
      while (j < end) {
        if (isP(j, '{') || isP(j, '[')) {
          for (const name of patternNames(j)) {
            addSymbol(name, 'value', j, j, exported);
            if (exported) exports.push({ exported: name, local: name, line: at(j).line });
          }
          j = pastType(close(j) + 1);
        } else if (at(j).t === 'id') {
          const nameK = j;
          let kind = 'value', body = -1, next = 0;
          const eq = pastType(typed && isP(j + 1, '!') ? j + 2 : j + 1);
          if (isP(eq, '=')) ({ kind, body, next = 0 } = initKind(eq + 1));
          const sym = addSymbol(at(nameK).v, kind, nameK, body > 0 ? body : nameK, exported);
          if (sym && kind === 'value' && t.v === 'const' && isP(eq, '=')) {
            const lit = literalAt(eq + 1);
            if (lit && declEnds(lit.next, end)) sym.literal = lit.text;
            else {
              const o = objectAt(eq + 1, end);
              const members = o >= 0 ? literalMembers(o) : [];
              if (members.length) sym.members = members;
            }
          }
          if (exported) exports.push({ exported: at(nameK).v, local: at(nameK).v, line: at(nameK).line });
          j = Math.max(j + 1, eq, next);
        } else { j++; continue; }
        // To the next declarator: a "," at depth 0 inside this statement.
        while (j < end && !(isP(j, ',') && at(j).d === 0)) j = past(j);
        j++;
      }
      k = Math.max(k, end - 1);
    }
  }
  untold(N);
  imports.sort((a, b) => a.line - b.line);
  return { imports, exports, symbols, strings };
}

// ---------------------------------------------------------------- resolving a specifier to a file

const NODE_BUILTINS = new Set(['assert', 'buffer', 'child_process', 'cluster', 'console', 'crypto', 'dgram', 'dns', 'events', 'fs', 'fs/promises', 'http', 'http2', 'https', 'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'querystring', 'readline', 'stream', 'string_decoder', 'test', 'timers', 'tls', 'tty', 'url', 'util', 'v8', 'vm', 'worker_threads', 'zlib', 'sqlite']);

/** "a/b/../c" → "a/c"; null when it leaves the repo. */
function normalizePath(p) {
  const out = [];
  for (const part of String(p).split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!out.length) return null; out.pop(); } else out.push(part);
  }
  return out.join('/');
}
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** A specifier without what a bundler takes after it ("./jar.svg?raw", "./map.js#top"); a "#" at its start is part of a name. */
const bareSpec = (spec) => { const k = spec.slice(1).search(/[?#]/); return k < 0 ? spec : spec.slice(0, k + 1); };

// Job mm2: the short names that a project sets up for its own folders: "@/cart" and "~/cart" (Next.js, Vite, Nuxt, Remix),
// "$lib/cart", "#db/client", "@parts/Jar", or "parts/Jar" from a base folder. They are looked for in src/, the folder itself
// and app/, of the nearest folder with one of these files, then of one above it. When no file is found, "@/x" and "~/x", which
// can be no package's name, are said to be missing; the rest is taken for a package ("$app/forms" is SvelteKit's own).
const PROJECT_FILES = ['package.json', 'tsconfig.json', 'jsconfig.json'];
const NO_PACKAGE = /^[@~]\//;

/** The repo paths, without an ending, that such a name written in `from` may mean, the likeliest first; [] when it is none. */
function shortNamePaths(spec, from, has) {
  const rest = spec.replace(/^[@~$#]\/?/, '');
  const out = [];
  if (rest === spec && !rest.includes('/')) return out;
  for (let d = dirOf(from); ; d = dirOf(d)) {
    if (!d || PROJECT_FILES.some((f) => has(`${d}/${f}`))) for (const sub of ['src', '', 'app']) out.push(normalizePath(`${d}/${sub}/${rest}`));
    if (!d) return out.filter(Boolean);
  }
}

/**
 * A specifier written in `from` → { kind: 'file', path, confidence, score? } | { kind: 'package', name } |
 * { kind: 'url', spec } | { kind: 'unresolved', spec }. `has(path)` says whether a repo file exists.
 * `served` (optional): { byUrl: Map(url path → repo file), urlOf: Map(repo file → url path) }, where the site
 * serves a repo file under another name (AO's site/build.mjs copies islands to /aisle/...). A browser import is
 * resolved against the importing file's served URL; such a link is INFERRED 0.85, since a rule found it.
 */
function resolveSpec(spec, from, has, served = null) {
  const raw = String(spec ?? '');
  const s = bareSpec(raw);
  if (/^node:/.test(s)) return { kind: 'package', name: s };
  if (NODE_BUILTINS.has(s)) return { kind: 'package', name: `node:${s}` };
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return { kind: 'url', spec: raw };
  const tryAll = (base) => {
    if (base === null) return null;
    for (const c of [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}/index.mjs`, `${base}/index.js`]) if (c && has(c)) return c;
    // Job mm2: a file written in TypeScript or JSX, by its name without an ending or by the .js it becomes when built.
    const stem = base.replace(/\.[cm]?jsx?$/, '');
    for (const e of ['ts', 'tsx', 'jsx', 'mts', 'cts']) for (const c of [`${stem}.${e}`, `${base}/index.${e}`]) if (has(c)) return c;
    return null;
  };
  const viaServed = (url) => (served && url !== null ? served.byUrl.get(`/${url}`) || null : null);
  if (s.startsWith('./') || s.startsWith('../') || s === '.' || s === '..') {
    const p = tryAll(normalizePath(`${dirOf(from)}/${s}`));
    if (p) return { kind: 'file', path: p, confidence: 'EXTRACTED' };
    const url = served?.urlOf.get(from);
    const q = url ? viaServed(normalizePath(`${dirOf(url)}/${s}`)) : null;
    return q && has(q) ? { kind: 'file', path: q, confidence: 'INFERRED', score: 0.85 } : { kind: 'unresolved', spec: raw };
  }
  if (s.startsWith('/')) {
    // A browser URL path (the site serves /engine/... and /vendor/...): mapped to a repo file by a rule.
    const p = viaServed(normalizePath(s)) || tryAll(normalizePath(s)) || tryAll(normalizePath(`site${s}`));
    return p && has(p) ? { kind: 'file', path: p, confidence: 'INFERRED', score: 0.85 } : { kind: 'unresolved', spec: raw };
  }
  for (const c of shortNamePaths(s, from, has)) { const p = tryAll(c); if (p) return { kind: 'file', path: p, confidence: 'INFERRED', score: 0.85 }; }
  if (NO_PACKAGE.test(s)) return { kind: 'unresolved', spec: raw };
  const parts = s.split('/');
  const name = s.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return name ? { kind: 'package', name } : { kind: 'unresolved', spec: raw };
}

// ---------------------------------------------------------------- D46's co-change, as partners.awk computes it

/**
 * commits: [{ files: [path] }] (merges list none and count for nothing); candidates: a Set of paths, or null for
 * all. → Map(file → [{ partner, jaccard, together }]), each list best first: a higher Jaccard, then the smaller
 * path, at most `top` long. jaccard(f, v) = together / (changes(f) + changes(v) - together), over every commit,
 * with no threshold and no skipping of big commits, so the map and the plugin's warning agree.
 * Job mm2: worked out once for each group of files that changed in the very same commits, not once for each file: they
 * have the same partners at the same scores. A project's first commit often adds every file at once, and file by file
 * that commit alone cost its files squared (10,000 files: 100 million pairs).
 */
function coChange(commits, candidates = null, top = COCHANGE_TOP) {
  const touched = new Map();     // file → [commit index], in the order the files are first met
  let n = 0;                     // the commits counted
  for (const c of commits || []) {
    const here = new Set();
    for (const f of c.files || []) if (f && !f.startsWith('"') && !/\.meta$/.test(f) && (!candidates || candidates.has(f))) here.add(f);
    if (!here.size) continue;
    for (const f of here) { const t = touched.get(f); if (t) t.push(n); else touched.set(f, [n]); }
    n++;
  }
  const groups = [], groupOf = new Map(), byCommits = new Map();
  for (const [f, of] of touched) {
    const key = of.join();
    let g = byCommits.get(key);
    if (!g) { byCommits.set(key, (g = { at: groups.length, of, files: [], best: [] })); groups.push(g); }
    g.files.push(f);
    groupOf.set(f, g);
  }
  const inCommit = Array.from({ length: n }, () => []);
  for (const g of groups) { g.files.sort((a, b) => (a < b ? -1 : 1)); for (const i of g.of) inCommit[i].push(g.at); }
  // Each group's best `top` + 1 files, one more than asked since a file is no partner of its own.
  const shared = new Int32Array(groups.length);
  for (const g of groups) {
    const met = [];
    for (const i of g.of) for (const h of inCommit[i]) if (shared[h]++ === 0) met.push(h);
    for (const at of met) {
      const h = groups[at], together = shared[at];
      shared[at] = 0;
      const jaccard = together / (g.of.length + h.of.length - together);
      for (const partner of h.files) {
        const last = g.best.length > top ? g.best[top] : null;
        if (last && (jaccard < last.jaccard || (jaccard === last.jaccard && partner > last.partner))) break;
        let k = g.best.length;
        while (k > 0 && (g.best[k - 1].jaccard < jaccard || (g.best[k - 1].jaccard === jaccard && g.best[k - 1].partner > partner))) k--;
        g.best.splice(k, 0, { partner, jaccard, together });
        if (g.best.length > top + 1) g.best.pop();
      }
    }
  }
  const out = new Map();
  for (const f of touched.keys()) out.set(f, groupOf.get(f).best.filter((b) => b.partner !== f).slice(0, top));
  return out;
}

/**
 * Which of the co-change links `links` ([[from, to]], the map's changes_with) pass STRICT_COCHANGE's filter
 * (job rea2, T5). A commit of more than rule.maxCommitFiles files, counted as git lists them (before the
 * candidates are applied), is left out; over the rest, with coChange's candidates and skips, a link passes with
 * at least rule.together commits that changed both files and a Jaccard of at least rule.score.
 * → { links, kept, keep: [[from, to, together, score]] }, keep in the order of `links`.
 */
function strictCoChange(commits, candidates = null, links = [], rule = STRICT_COCHANGE) {
  const changes = new Map(), touched = new Map();
  let idx = 0;
  for (const c of commits || []) {
    const all = new Set((c.files || []).filter(Boolean));
    if (!all.size || all.size > rule.maxCommitFiles) continue;
    let any = false;
    for (const f of all) {
      if (f.startsWith('"') || /\.meta$/.test(f) || (candidates && !candidates.has(f))) continue;
      changes.set(f, (changes.get(f) || 0) + 1);
      let t = touched.get(f);
      if (!t) touched.set(f, (t = new Set()));
      t.add(idx);
      any = true;
    }
    if (any) idx++;
  }
  const keep = [];
  for (const [from, to] of links) {
    const a = touched.get(from), b = touched.get(to);
    if (!a || !b) continue;
    const [small, big] = a.size <= b.size ? [a, b] : [b, a];
    let together = 0;
    for (const i of small) if (big.has(i)) together++;
    const score = together / (changes.get(from) + changes.get(to) - together);
    if (together >= rule.together && score >= rule.score) keep.push([from, to, together, score]);
  }
  return { links: links.length, kept: keep.length, keep };
}

// ---------------------------------------------------------------- the goal, its steps and the decision rows

/**
 * aisle/GOAL.md → { goal, steps: [{ id, label }] }: line 1 is the goal; "The base, in order" lists the steps. Job mm2: a
 * line 1 that is only a heading ("# The goal") is passed over, as goalLine does for every chat's first line.
 */
function readGoal(text) {
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  const first = (lines.find((l) => l.trim()) || '').trim();
  const goal = (first.startsWith('#') && goalLine(text)) || first.replace(/^#+\s*/, '');
  const steps = [];
  let inBase = false;
  for (const l of lines) {
    if (/\*\*The base, in order\.?\*\*/i.test(l)) { inBase = true; continue; }
    if (inBase) {
      const m = /^\s*(\d{1,2})\.\s+\*\*(.+?)\*\*/.exec(l);
      if (m) steps.push({ id: m[1], label: m[2].replace(/\.$/, '') });
      else if (/^\s*\*\*/.test(l) && steps.length) inBase = false;
    }
  }
  steps.push({ id: 'proof', label: 'The proof and the company around it' }, { id: 'shelf', label: 'The parked shelf' });
  return { goal, steps };
}

/** decisions/DECISIONS.md → [{ id, date, title, status, line }]. */
function readDecisions(text) {
  const out = [];
  String(text ?? '').split(/\r?\n/).forEach((l, i) => {
    const m = /^\|\s*(D\d{1,5})\s*\|\s*([0-9-]{10})\s*\|\s*(.*)$/.exec(l);
    if (!m) return;
    const cells = m[3].split(' | ');
    const title = (/\*\*(.+?)\*\*/.exec(cells[0] || '')?.[1] || cells[0] || '').trim();
    out.push({ id: `D${Number(m[1].slice(1))}`, date: m[2], title: cut(title, 160), status: (cells[2] || '').trim().slice(0, 2).trim(), line: i + 1 });
  });
  return out;
}
const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length <= n ? t : `${t.slice(0, n - 1)}…`; };

// ---------------------------------------------------------------- what each file served: the job ties

/** Repo paths written in a text, kept only when the file exists: the plan's own rule (linePaths, D117), filtered. */
function pathsIn(text, has) {
  return linePaths(text).filter((p) => has(p));
}

/** The job ids a commit subject names: case-sensitive, and none written after "steering", "case" or "cases". */
function subjectJobs(subject, jobIds) {
  const s = String(subject ?? '');
  const stop = /\b(steering|cases?)\b/i.exec(s);
  const found = [];
  for (const m of s.matchAll(/[A-Za-z0-9][A-Za-z0-9_]*/g)) {
    if (stop && m.index > stop.index) break;
    if (jobIds.has(m[0]) && !found.includes(m[0])) found.push(m[0]);
  }
  return found;
}

/**
 * The job ids a commit message carries (D106; the brain's decision 6, job s14): every line that starts
 * "AIsle-Job: <id>", whether git reads it as a trailer or not. By 2026-10-28, 8 of the 9 commits with one had a blank
 * line between it and "Co-Authored-By:", so git's trailer parser, which reads only the last paragraph, saw none of
 * them. The same form tools/now.mjs reads for its live sign. → [id], each once, in the order written.
 */
function jobLines(message) {
  // Blanks only, never a line break, after the colon: an empty "AIsle-Job:" line names no job (the second check).
  return [...new Set([...String(message ?? '').matchAll(/^AIsle-Job:[ \t]*([A-Za-z0-9#._-]+)/gim)].map((m) => m[1]))];
}

/**
 * D106's measure, "the share of commits carrying a job id": commits [{ trailers, jobs? }] (readHistory's; `jobs` the
 * ids of every AIsle-Job line, `trailers` the ones git reads as trailers) → { commits, carrying, trailer, byJob }:
 * how many commits there are, how many carry a job id as a trailer or a body line, how many of those git sees as a
 * trailer, and per job id how many commits carry it (most first, then by id).
 */
function jobIdCount(commits = []) {
  let carrying = 0, trailer = 0;
  const by = new Map();
  for (const c of commits) {
    const ids = [...new Set([...(c.jobs || []), ...(c.trailers || [])])];
    if (!ids.length) continue;
    carrying++;
    if ((c.trailers || []).length) trailer++;
    for (const id of ids) by.set(id, (by.get(id) || 0) + 1);
  }
  const byJob = Object.fromEntries([...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)));
  return { commits: commits.length, carrying, trailer, byJob };
}

/**
 * plan (parsePlan's), planLines (its text split in lines), commits [{ hash, parents, subject, trailers, jobs?, files }],
 * has(path), proofItems → [{ file, job, confidence, score?, evidence, rule }], one per way a file was tied, before
 * roll-up. A commit's AIsle-Job ids are its `jobs` (every such line, decision 6), or its `trailers` when it has no
 * `jobs`. proofItems { <id>: { checks: [text], evidence: [text] } }: what tools/plan-shrink.mjs moved off a done job's
 * line to research/plan-proof/<id>.md (D176, job pl3), read by the line's rules (its evidence items, and the paths it
 * names); tools/aisle-map.mjs passes only those items, never the whole file.
 * `since`: the hash of the commit that added the plan, '' when no commit has it yet; a commit older than it ties nothing
 * by its words (D117, job mm2: its "v2" is no job's id), but one that the plan names as evidence still does. Left out,
 * every commit's words count.
 */
function jobTies(plan, planLines, commits, has, proofItems = {}, since = undefined) {
  const ties = [];
  const jobs = plan.nodes.filter((n) => n.kind === 'Job');
  const jobIds = new Set(jobs.map((j) => j.id));
  const byShort = new Map();
  for (const c of commits) byShort.set(c.hash.slice(0, 7), c);
  const commitFor = (h) => {
    const c = byShort.get(h.slice(0, 7));
    return c && c.hash.startsWith(h) ? c : null;
  };
  const tieable = (c) => {
    if ((c.parents || []).length > 1) return null;
    const files = (c.files || []).filter((f) => !isBookkeeping(f));
    return files.length && files.length <= MAX_COMMIT_FILES ? files.filter(has) : null;
  };
  // The line's rules, for a job's evidence items and for the words that name paths, read where they stand (`at`).
  const fromEvidence = (j, items, at, inFile = '') => {
    for (const e of items) {
      if (e.kind === 'test') for (const p of pathsIn(` ${e.text}`, has)) ties.push({ file: p, job: j.id, confidence: 'EXTRACTED', evidence: `${at} evidence test`, rule: 'evidence-test' });
      if (e.kind === 'commit') {
        const c = commitFor(e.text);
        const files = c && tieable(c);
        if (files) for (const f of files) ties.push({ file: f, job: j.id, confidence: 'INFERRED', score: MEASURED['evidence-commit'], evidence: `commit ${c.hash.slice(0, 7)} (the job's evidence${inFile ? `, in ${inFile}` : ''})`, rule: 'evidence-commit' });
      }
    }
  };
  const fromWords = (j, words, at) => {
    for (const p of pathsIn(` ${words}`, has)) if (!isBookkeeping(p)) ties.push({ file: p, job: j.id, confidence: 'EXTRACTED', evidence: `${at} names it`, rule: 'named' });
  };
  for (const j of jobs) {
    const at = `aisle/PLAN.md:${j.line}`;
    for (const l of j.links || []) if (l.kind === 'file' && has(l.id)) ties.push({ file: l.id, job: j.id, confidence: 'EXTRACTED', evidence: `${at} links`, rule: 'link' });
    fromEvidence(j, j.evidence || [], at);
    fromWords(j, planLines[j.line - 1] || '', at);
    // What plan-shrink moved off the line (D176): read as if it still stood there.
    const moved = proofItems && Object.hasOwn(proofItems, j.id) ? proofItems[j.id] : null;
    if (moved) {
      const file = `research/plan-proof/${j.id}.md`;
      const evidence = moved.evidence || [], checks = moved.checks || [];
      fromEvidence(j, evidence.flatMap((x) => readEvidence(x).items), file, file);
      fromWords(j, [...checks, ...evidence].join(' | '), file);
    }
  }
  const knew = since === undefined ? commits : commits.slice(0, since ? commits.findIndex((c) => c.hash === since) + 1 : 0);
  for (const c of knew) {
    const files = tieable(c);
    if (!files) continue;
    for (const id of c.jobs || c.trailers || []) if (jobIds.has(id)) for (const f of files) ties.push({ file: f, job: id, confidence: 'EXTRACTED', evidence: `commit ${c.hash.slice(0, 7)} AIsle-Job: ${id}`, rule: 'trailer' });
    const named = subjectJobs(c.subject, jobIds);
    if (!named.length || named.length > MAX_SUBJECT_JOBS) continue;
    const score = named.length === 1 ? MEASURED['subject-one'] : 0.75;
    for (const id of named) for (const f of files) ties.push({ file: f, job: id, confidence: 'INFERRED', score, evidence: `commit ${c.hash.slice(0, 7)} "${cut(c.subject, 80)}"`, rule: named.length === 1 ? 'subject-one' : 'subject-few' });
  }
  return ties;
}
const strength = (e) => (e.confidence === 'EXTRACTED' ? 1 : e.score || 0);

// ---------------------------------------------------------------- the map

const ext = (p) => (/\.([A-Za-z0-9]+)$/.exec(p)?.[1] || '').toLowerCase();
const LANG = { mjs: 'js', js: 'js', cjs: 'js', jsx: 'js', ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts', sh: 'sh', py: 'py', awk: 'awk', ps1: 'ps1', md: 'md', json: 'json', html: 'html', css: 'css', yml: 'yaml', yaml: 'yaml', toml: 'toml', txt: 'text' };

// What is code, by a file's ending. Job mm2: the common languages of other people's projects too, which were called
// "data" (a shop written in .tsx or a server in .go had no code on its map). Only the files of isScannable and isPython are
// read inside; the others are on the map by name.
const CODE = new Set(`mjs js cjs jsx ts tsx mts cts sh py awk ps1
  vue svelte astro bash zsh fish psm1 bat cmd pyw ipynb go rs java kt kts scala groovy clj cljs swift m mm
  c h cc cpp cxx hh hpp cs fs vb rb erb php pl pm lua r jl dart ex exs erl hs ml elm zig nim gd sol sql glsl hlsl wgsl
  shader`.split(/\s+/));

/** Is this a file of code, or a test written in code, by its ending? */
const isCode = (p) => CODE.has(ext(p));
const isScannable = (p) => ['js', 'ts'].includes(LANG[ext(p)]) && !/\.min\.js$/.test(p) && !p.startsWith('site/vendor/');

/** How scanModule reads a file, by its ending. Elements stand in .js files too, and never in a .ts one, where `<Jar>x` is a cast. */
const scanAs = (p) => ({ typed: LANG[ext(p)] === 'ts', jsx: !['ts', 'mts', 'cts'].includes(ext(p)) });
const isPython = (p) => ext(p) === 'py';

// A test by its place or its name. Job mm2: also as other projects name them, cart.spec.ts, cart_test.go, CartTest.java.
const isTestFile = (p) => /(^|\/)(tests?|__tests__)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(p)
  || /_(test|spec)\.(go|rb|dart|exs|c|cc|cpp)$/.test(p) || /[a-z0-9](Tests?|Spec)\.(java|kt|cs|scala|groovy|swift|php)$/.test(p);
const isVendor = (p) => /(^|\/)(vendor|node_modules)\//.test(p) || /\.min\.js$/.test(p);
function roleOf(p) {
  const e = ext(p);
  if (isVendor(p)) return 'vendor';
  if (isTestFile(p)) return 'test';
  if (CODE.has(e)) return 'code';
  if (['md'].includes(e)) return 'doc';
  if (['json', 'yml', 'yaml', 'toml'].includes(e) || /(^|\/)\.[^/]+$/.test(p)) return 'config';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'woff', 'woff2', 'mp4', 'webm', 'wasm', 'onnx', 'pdf'].includes(e)) return 'asset';
  return 'data';
}

// A Python top-level `NAME = literal` (or `NAME: type = literal`) on one line, a note after "#" allowed: the number
// (a minus sign before it allowed) or the one-line string in plain quotes, as written. Anything else is no literal.
const PY_LITERAL = /^\s*=\s*(-?(?:0[xXoObB][0-9a-fA-F_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?j?)|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*(?:#.*)?$/;
function pyLiteral(line, name) {
  const l = String(line ?? '').replace(/\r$/, '');
  if (!l.startsWith(name)) return null;
  let rest = l.slice(name.length);
  if (/^\s*:/.test(rest)) { const eq = rest.indexOf('='); if (eq < 0) return null; rest = rest.slice(eq); }
  const m = PY_LITERAL.exec(rest);
  return m ? capLiteral(m[1]) : null;
}

/**
 * Builds the map. inputs: { files: [{ path, bytes, text? }] (text for the scannable files), goalText, planText,
 * decisionsText, commits (newest first), cochangeCandidates (a Set, or null), head, builtAt, python, proofItems, planSince }.
 * python: false leaves .py files unread (the Python pass is on by default; it adds to the map and changes nothing
 * else). proofItems: a done job's checks and evidence that tools/plan-shrink.mjs moved to its proof file (jobTies).
 * planSince: the commit that added the plan (jobTies' since). ignored: asked once, with the paths every import that names
 * no file could mean, → a Set of those git ignores.
 * → { schema, schema_version, directed, built_at, built_at_commit, goal, counts, problems, nodes, edges }.
 */
function buildMap(inputs) {
  const { files = [], goalText = '', planText = '', decisionsText = '', commits = [], cochangeCandidates = null, head = '', builtAt = '', served: servedList = [], ignored = null, python = true, proofItems = {}, planSince = undefined, readCap = null, alwaysRead = [] } = inputs || {};
  const nodes = new Map();
  const edges = [];
  const edgeKeys = new Map();
  const problems = [];
  const outside = [];
  const addNode = (n) => { if (!nodes.has(n.id)) nodes.set(n.id, n); return nodes.get(n.id); };
  const addEdge = (e) => {
    const key = `${e.from}\u0000${e.to}\u0000${e.rel}`;
    const old = edgeKeys.get(key);
    if (old) { old.n = (old.n || 1) + 1; if (strength(e) > strength(old)) { old.confidence = e.confidence; old.evidence = e.evidence; if (e.score) old.score = e.score; else delete old.score; } return old; }
    const clean = { from: e.from, to: e.to, rel: e.rel, confidence: e.confidence };
    if (e.confidence === 'INFERRED') clean.score = e.score;
    if (e.evidence) clean.evidence = e.evidence;
    if (e.weight !== undefined) clean.weight = e.weight;
    if (e.together !== undefined) clean.together = e.together;
    edges.push(clean);
    edgeKeys.set(key, clean);
    return clean;
  };

  // The middle: the goal, its steps, the departments.
  const { goal, steps } = readGoal(goalText);
  const plan = parsePlan(planText);
  addNode({ id: 'goal', kind: 'goal', label: goal || '(aisle/GOAL.md has no first line)' });
  // Job mm2: a goal with no "The base, in order" has no steps, so the two that readGoal adds after a base's own (the proof,
  // the parked shelf) stand on the map only where a job says it is in one. Two empty steps stood by other projects' goals.
  const base = steps.some((s) => /^\d/.test(s.id));
  for (const s of steps.filter((x) => base || plan.nodes.some((n) => n.step === x.id))) { addNode({ id: `step:${s.id}`, kind: 'step', label: s.label }); addEdge({ from: 'goal', to: `step:${s.id}`, rel: 'contains', confidence: 'EXTRACTED', evidence: 'aisle/GOAL.md' }); }

  // The plan: domains and sub-domains as areas (their names as the path), jobs, and the departments they sit in.
  for (const p of plan.problems) problems.push(`aisle/PLAN.md: ${p}`);
  const planLines = String(planText).split(/\r?\n/);
  const areaId = new Map();
  const deptName = (k) => DEPARTMENTS.find((d) => d.key === k)?.name || k;
  for (const n of plan.nodes) {
    if (n.kind !== 'Domain' && n.kind !== 'Sub-domain') continue;
    const names = [];
    let overseer = '';
    for (let p = n; p && p.kind !== 'Owner'; p = p.parent) { if (p.kind === 'Overseer') overseer = p.name; else names.unshift(p.name); }
    let id = `area:${names.join('/')}`;
    if (nodes.has(id)) id = `area:${overseer}/${names.join('/')}`;
    areaId.set(n, id);
    addNode({ id, kind: 'area', label: n.name, level: n.kind === 'Domain' ? 'domain' : 'sub-domain', overseer, line: n.line });
    if (n.kind === 'Domain') {
      if (n.dept) {
        addNode({ id: `dept:${n.dept}`, kind: 'department', label: deptName(n.dept) });
        addEdge({ from: 'goal', to: `dept:${n.dept}`, rel: 'contains', confidence: 'EXTRACTED', evidence: 'aisle/PLAN.md dept tags' });
        addEdge({ from: `dept:${n.dept}`, to: id, rel: 'contains', confidence: 'EXTRACTED', evidence: `aisle/PLAN.md:${n.line}` });
      } else addEdge({ from: 'goal', to: id, rel: 'contains', confidence: 'EXTRACTED', evidence: `aisle/PLAN.md:${n.line}` });
    } else {
      let up = n.parent;
      while (up && !areaId.has(up)) up = up.parent;
      addEdge({ from: up ? areaId.get(up) : 'goal', to: id, rel: 'contains', confidence: 'EXTRACTED', evidence: `aisle/PLAN.md:${n.line}` });
    }
  }
  const decisions = readDecisions(decisionsText);
  for (const d of decisions) addNode({ id: `decision:${d.id}`, kind: 'decision', label: d.title, date: d.date, status: d.status, line: d.line });
  const jobs = plan.nodes.filter((n) => n.kind === 'Job');
  for (const j of jobs) {
    const id = `job:${j.id}`;
    addNode({ id, kind: 'job', label: cut(j.title, 160), status: j.status, type: j.type || '', step: j.step || '', priority: j.priority || 'normal', owner: j.owner || '', doneWhen: cut(j.doneWhen, 300), line: j.line });
    let up = j.parent;
    while (up && !areaId.has(up)) up = up.parent;
    addEdge({ from: up ? areaId.get(up) : 'goal', to: id, rel: 'contains', confidence: 'EXTRACTED', evidence: `aisle/PLAN.md:${j.line}` });
    if (j.step && nodes.has(`step:${j.step}`)) addEdge({ from: id, to: `step:${j.step}`, rel: 'in_step', confidence: 'EXTRACTED', evidence: `aisle/PLAN.md:${j.line}` });
    const cited = new Set([...(j.links || []), ...(j.waits || [])].filter((l) => l.kind === 'decision').map((l) => l.id));
    // A decision named in what plan-shrink moved off a done job's line (D176) is still cited, as on the line.
    const moved = proofItems && Object.hasOwn(proofItems, j.id) ? [...(proofItems[j.id].checks || []), ...(proofItems[j.id].evidence || [])] : [];
    for (const m of [planLines[j.line - 1] || '', ...moved].join(' | ').matchAll(/\bD(\d{1,5})\b/g)) cited.add(`D${Number(m[1])}`);
    for (const d of cited) if (nodes.has(`decision:${d}`)) addEdge({ from: id, to: `decision:${d}`, rel: 'cites', confidence: 'EXTRACTED', evidence: `aisle/PLAN.md:${j.line}` });
  }

  // The files, and inside the scannable ones their symbols, imports and exports.
  const fileSet = new Set(files.map((f) => f.path));
  const has = (p) => fileSet.has(p);
  const served = { byUrl: new Map(), urlOf: new Map() };
  for (const s of servedList) if (s && s.url && has(s.path)) { served.byUrl.set(s.url, s.path); if (!served.urlOf.has(s.path)) served.urlOf.set(s.path, s.url); }
  const scans = new Map();
  const pyScans = new Map();
  const pyText = new Map();
  for (const f of files) {
    const node = addNode({ id: f.path, kind: 'file', label: f.path.split('/').pop(), path: f.path, lang: LANG[ext(f.path)] || ext(f.path) || 'none', role: roleOf(f.path), bytes: f.bytes ?? null });
    if (typeof f.text === 'string') node.lines = f.text.split('\n').length;
    if (typeof f.text === 'string' && isScannable(f.path)) {
      try { scans.set(f.path, scanModule(f.text, scanAs(f.path))); } catch (e) { problems.push(`${f.path}: could not be read (${e.message})`); }
    }
    if (python && typeof f.text === 'string' && isPython(f.path)) {
      try { pyScans.set(f.path, scanPython(f.text)); pyText.set(f.path, f.text); } catch (e) { problems.push(`${f.path}: could not be read (${e.message})`); }
    }
  }
  // Job rea2 (T4): the files of a kind the scanner reads that were listed but given no text, each with why.
  const unread = unreadOf(files, python);
  for (const f of unread.list) nodes.get(f.path).unread = f.why;
  const symId = (file, s) => `${file}#${s.parent ? `${s.parent}.` : ''}${s.name}`;
  for (const [file, sc] of [...scans, ...pyScans]) {
    const pyLines = pyScans.has(file) ? pyText.get(file).split('\n') : null;
    for (const s of sc.symbols) {
      const id = symId(file, s);
      if (nodes.has(id)) continue;
      const literal = s.literal ?? (pyLines && s.kind === 'value' && !s.parent && s.line === s.endLine ? pyLiteral(pyLines[s.line - 1], s.name) : null);
      addNode({ id, kind: s.kind, label: s.parent ? `${s.parent}.${s.name}` : s.name, file, line: s.line, endLine: s.endLine, exported: s.exported, ...(literal !== null && literal !== undefined ? { literal } : {}), ...(s.members ? { members: s.members } : {}) });
      addEdge({ from: s.parent ? `${file}#${s.parent}` : file, to: id, rel: 'contains', confidence: 'EXTRACTED', evidence: `${file}:${s.line}` });
    }
  }
  // What each file exports, for following an import to the symbol that declares it.
  const exportTable = (file) => {
    const sc = scans.get(file);
    const local = new Map(), re = new Map(), stars = [];
    if (!sc) return { local, re, stars, imported: new Map() };
    const imported = new Map();
    for (const im of sc.imports) {
      if (im.kind === 'static') { if (im.default) imported.set(im.default, { spec: im.spec, name: 'default' }); for (const x of im.names) imported.set(x.local, { spec: im.spec, name: x.imported }); }
      if (im.kind === 'reexport') for (const x of im.names) if (x.imported !== '*') re.set(x.local, { spec: im.spec, name: x.imported });
      if (im.kind === 'reexport-all') stars.push(im.spec);
    }
    for (const e of sc.exports) local.set(e.exported, e.local);
    return { local, re, stars, imported };
  };
  const tables = new Map();
  const tableOf = (f) => { if (!tables.has(f)) tables.set(f, exportTable(f)); return tables.get(f); };
  const target = (spec, from) => { const r = resolveSpec(spec, from, has, served); return r.kind === 'file' ? r.path : null; };
  // The symbol that an import of `name` from `file` means, through every re-export on the way. Worked out once for each name
  // of a file, and no file is entered twice for it: with 150 files behind one index.ts each import walked them all (job mm2).
  const meant = new Map();
  const resolveExport = (file, name) => {
    const key = `${file}\u0000${name}`;
    if (!meant.has(key)) meant.set(key, followExport(file, name, new Set()));
    return meant.get(key);
  };
  const followExport = (file, name, seen) => {
    const key = `${file}\u0000${name}`;
    if (seen.has(key) || !scans.has(file)) return null;
    seen.add(key);
    const t = tableOf(file);
    if (t.local.has(name)) {
      const local = t.local.get(name);
      const sym = scans.get(file).symbols.find((s) => s.name === local && !s.parent);
      if (sym) return symId(file, sym);
      const imp = t.imported.get(local);
      if (imp) { const f2 = target(imp.spec, file); return f2 ? followExport(f2, imp.name, seen) : null; }
      return null;
    }
    if (t.re.has(name)) { const r = t.re.get(name); const f2 = target(r.spec, file); return f2 ? followExport(f2, r.name, seen) : null; }
    if (name === 'default') return null;
    const found = new Set();
    t.starFiles ??= t.stars.map((spec) => target(spec, file)).filter(Boolean);
    for (const f2 of t.starFiles) { const r = followExport(f2, name, seen); if (r) found.add(r); }
    return found.size === 1 ? [...found][0] : null;
  };
  const lost = [];           // the imports that name no file: { evidence, spec, cands }, asked about together below
  for (const [file, sc] of scans) {
    const test = isTestFile(file);
    const importedFiles = new Set();
    for (const im of sc.imports) {
      const r = resolveSpec(im.spec, file, has, served);
      const evidence = `${file}:${im.line}`;
      if (r.kind === 'package') {
        addNode({ id: `pkg:${r.name}`, kind: 'package', label: r.name });
        addEdge({ from: file, to: `pkg:${r.name}`, rel: 'imports', confidence: 'EXTRACTED', evidence });
        continue;
      }
      const short = NO_PACKAGE.test(im.spec);
      if (r.kind === 'unresolved' && (short || /^[./]/.test(im.spec))) {
        const s = bareSpec(im.spec);
        const cands = short ? shortNamePaths(s, file, has) : s.startsWith('/') ? [normalizePath(s), normalizePath(`site${s}`)] : [normalizePath(`${dirOf(file)}/${s}`)];
        lost.push({ evidence, spec: cut(im.spec, 80), short, cands: cands.filter(Boolean) });
        continue;
      }
      if (r.kind !== 'file') continue;
      const rel = im.kind === 'reexport' || im.kind === 'reexport-all' ? 're_exports' : 'imports';
      addEdge({ from: file, to: r.path, rel, confidence: r.confidence, score: r.score, evidence });
      importedFiles.add(r.path);
      const named = [...(im.default ? [{ imported: 'default' }] : []), ...im.names.filter((x) => x.imported !== '*')];
      for (const x of named) {
        const s = resolveExport(r.path, x.imported);
        if (s && nodes.has(s)) addEdge({ from: file, to: s, rel: 'uses', confidence: r.confidence, score: r.score, evidence });
      }
    }
    if (test) for (const f of importedFiles) if (!isTestFile(f)) addEdge({ from: file, to: f, rel: 'tests', confidence: 'INFERRED', score: 0.95, evidence: `${file} imports it` });
    // Paths written in the code: a file this one reads or runs.
    const seenRef = new Set();
    for (const st of sc.strings) {
      const v = st.v.trim();
      if (v.length < 3 || v.length > 200 || !v.includes('/') && !v.includes('.')) continue;
      const cands = [normalizePath(v.replace(/^\.\//, '')), v.startsWith('.') ? normalizePath(`${dirOf(file)}/${v}`) : null];
      for (const c of cands) {
        if (!c || c === file || !has(c) || importedFiles.has(c) || seenRef.has(c)) continue;
        seenRef.add(c);
        addEdge({ from: file, to: c, rel: 'refers_to', confidence: 'INFERRED', score: 0.75, evidence: `${file}:${st.line}` });
        if (test && !isTestFile(c) && isScannable(c)) addEdge({ from: file, to: c, rel: 'tests', confidence: 'INFERRED', score: 0.75, evidence: `${file}:${st.line} names it` });
      }
    }
  }
  // A file git ignores, such as a large binary fetched by tools/vendor.mjs, is outside the map, not missing.
  const apart = lost.length && ignored ? ignored(lost.flatMap((l) => l.cands)) : new Set();
  for (const l of lost) {
    if (l.cands.some((c) => apart.has(c))) outside.push(`${l.evidence}: imports "${l.spec}", a file git ignores`);
    else problems.push(l.short ? `${l.evidence}: no file was found for import "${l.spec}", a short name of the project's own` : `${l.evidence}: import "${l.spec}" names no file in the repo`);
  }

  // The Python files' imports: modules to project files or packages, names to the symbols they bind.
  if (pyScans.size) pythonLinks({ pyScans, has, fileSet, nodes, addNode, addEdge, problems, symId });

  // What each file served: the job ties, one serves edge per file and job, the strongest kept.
  const ties = jobTies(plan, planLines, commits, has, proofItems, planSince);
  for (const t of ties) if (nodes.has(`job:${t.job}`)) addEdge({ from: t.file, to: `job:${t.job}`, rel: 'serves', confidence: t.confidence, score: t.score, evidence: t.evidence });
  // D46's co-change partners.
  const cc = coChange(commits, cochangeCandidates || fileSet);
  for (const [f, list] of cc) {
    if (!nodes.has(f)) continue;
    for (const p of list) if (nodes.has(p.partner)) addEdge({ from: f, to: p.partner, rel: 'changes_with', confidence: 'EXTRACTED', weight: Math.round(p.jaccard * 1000) / 1000, together: p.together, evidence: `git log: ${p.together} commits together` });
  }
  // Job rea2 (T5): how many of those links pass the stricter filter, counted beside them; every link stays.
  const strict = strictCoChange(commits, cochangeCandidates || fileSet, edges.filter((e) => e.rel === 'changes_with').map((e) => [e.from, e.to]));
  const cochange_strict = { links: strict.links, kept: strict.kept, rule: { together: STRICT_COCHANGE.together, score: STRICT_COCHANGE.score, max_commit_files: STRICT_COCHANGE.maxCommitFiles } };

  // The roll-up: on every file the jobs it serves, best first; a symbol inherits its file's (via: file).
  const servesOf = new Map();
  for (const e of edges) if (e.rel === 'serves') { let l = servesOf.get(e.from); if (!l) servesOf.set(e.from, (l = [])); l.push(e); }
  for (const [f, l] of servesOf) {
    l.sort((a, b) => strength(b) - strength(a) || (a.to < b.to ? -1 : 1));
    const n = nodes.get(f);
    if (n) n.jobs = l.map((e) => ({ job: e.to.slice(4), confidence: e.confidence, ...(e.score ? { score: e.score } : {}) }));
  }
  for (const n of nodes.values()) if (['function', 'class', 'method', 'value'].includes(n.kind) && nodes.get(n.file)?.jobs) n.jobs = nodes.get(n.file).jobs.map((j) => ({ ...j, via: 'file' }));

  const list = [...nodes.values()];
  const counts = { nodes: list.length, edges: edges.length, byKind: tally(list, (n) => n.kind), byRel: tally(edges, (e) => e.rel), byConfidence: tally(edges, (e) => e.confidence) };
  // D106's measure (job s14): the commits of the history read that carry a job id.
  const job_commits = jobIdCount(commits);
  const notRead = { listed: files.length, read: files.filter((f) => typeof f.text === 'string').length, files: unread.list.length, byWhy: unread.byWhy, biggest: unread.biggest, cap: readCap, exempt: [...alwaysRead] };
  return { schema: MAP_SCHEMA, schema_version: MAP_SCHEMA_VERSION, directed: true, built_at: builtAt, built_at_commit: head, goal, counts, job_commits, unread: notRead, cochange_strict, problems, outside, nodes: list, edges };
}

// Why a file was listed but not read, as tools/aisle-map.mjs's collect says it (`skipped`); 'untold' when a caller
// gave no text and no reason.
const UNREAD_WHY = { size: 'over the size cap', ignored: 'in .aisle-map-ignore', unreadable: 'could not be read', untold: 'given no text' };

/**
 * The files of a kind the scanner reads (JavaScript, TypeScript, and .py when the Python pass is on) that have no text:
 * → { list: [{ path, bytes, why }], byWhy: { size, ignored, ... } in UNREAD_WHY's order, biggest: { path, bytes, why } | null }.
 * Files of other kinds (Markdown, JSON, images) are listed by design and never read, so they are not counted.
 */
function unreadOf(files, python = true) {
  const list = [];
  for (const f of files || []) {
    if (!(isScannable(f.path) || (python && isPython(f.path))) || typeof f.text === 'string') continue;
    list.push({ path: f.path, bytes: f.bytes ?? 0, why: Object.hasOwn(UNREAD_WHY, f.skipped) ? f.skipped : 'untold' });
  }
  const byWhy = {};
  for (const k of Object.keys(UNREAD_WHY)) { const n = list.filter((f) => f.why === k).length; if (n) byWhy[k] = n; }
  let biggest = null;
  for (const f of list) if (!biggest || f.bytes > biggest.bytes) biggest = f;
  return { list, byWhy, biggest: biggest && { ...biggest } };
}

/**
 * The Python pass's links, added after the JavaScript ones so those keep their order: `imports` to each project
 * file a module or submodule resolves to, `pkg:py:<name>` for a module outside the project, `uses` from a file
 * to the symbol a `from m import name` binds (followed through re-imports, as an __init__.py makes them),
 * `tests` from a test file to the code it imports, `refers_to` for a path written in a string, and a problem
 * for a relative import that names no file or for text the lexer could not close.
 */
function pythonLinks({ pyScans, has, fileSet, nodes, addNode, addEdge, problems, symId }) {
  const dirs = new Set();
  for (const p of fileSet) for (let d = dirOf(p); d && !dirs.has(d); d = dirOf(d)) dirs.add(d);
  const isDir = (d) => dirs.has(d);
  const hasSrc = dirs.has('src');
  const resolveCache = new Map();
  const resolve = (im, file) => {
    const key = `${im.level}\u0000${im.module}\u0000${file}`;
    if (!resolveCache.has(key)) resolveCache.set(key, resolvePython(im.level, im.module, file, has, isDir, hasSrc));
    return resolveCache.get(key);
  };
  // The symbol `name` means in `file`: its own top-level one, or the one an import there binds to that name. Worked out once,
  // as buildMap's resolveExport is.
  const meant = new Map();
  const symbolOf = (file, name) => {
    const key = `${file}\u0000${name}`;
    if (!meant.has(key)) meant.set(key, followName(file, name, new Set()));
    return meant.get(key);
  };
  const followName = (file, name, seen) => {
    const key = `${file}\u0000${name}`;
    const sc = pyScans.get(file);
    if (!sc || seen.has(key)) return null;
    seen.add(key);
    const own = sc.symbols.find((s) => !s.parent && s.name === name);
    if (own) return symId(file, own);
    for (const im of sc.imports) {
      const x = im.kind === 'from' && im.names.find((y) => y.local === name);
      if (!x) continue;
      const r = resolve(im, file);
      if (r.kind !== 'file' || submodule(r.pkgDir, x.imported, has)) return null;
      return followName(r.path, x.imported, seen);
    }
    const found = new Set();
    for (const im of sc.imports) {
      if (!im.star) continue;
      const r = resolve(im, file);
      const s = r.kind === 'file' ? followName(r.path, name, seen) : null;
      if (s) found.add(s);
    }
    return found.size === 1 ? [...found][0] : null;
  };
  for (const [file, sc] of pyScans) {
    const test = isTestFile(file);
    const importedFiles = new Set();
    const link = (to, r, evidence) => { addEdge({ from: file, to, rel: 'imports', confidence: r.confidence, score: r.score, evidence }); importedFiles.add(to); };
    for (const im of sc.imports) {
      const evidence = `${file}:${im.line}`;
      const r = resolve(im, file);
      if (r.kind === 'package') {
        addNode({ id: `pkg:py:${r.name}`, kind: 'package', label: r.name, lang: 'py' });
        addEdge({ from: file, to: `pkg:py:${r.name}`, rel: 'imports', confidence: 'EXTRACTED', evidence });
        continue;
      }
      if (r.kind === 'unresolved') { problems.push(`${evidence}: import "${cut(im.spec, 80)}" names no file in the repo`); continue; }
      if (im.kind === 'import') { if (r.kind === 'file' && r.path !== file) link(r.path, r, evidence); continue; }
      // from m import a, b: a submodule is a file of its own; any other name is a symbol of m.
      let needsModule = im.star || !im.names.length;
      for (const x of im.names) {
        const sub = submodule(r.pkgDir, x.imported, has);
        if (sub) { if (sub !== file) link(sub, r, evidence); continue; }
        needsModule = true;
        const s = r.kind === 'file' ? symbolOf(r.path, x.imported) : null;
        if (s && nodes.has(s)) addEdge({ from: file, to: s, rel: 'uses', confidence: r.confidence, score: r.score, evidence });
      }
      if (needsModule && r.kind === 'file' && r.path !== file) link(r.path, r, evidence);
    }
    if (test) for (const f of importedFiles) if (!isTestFile(f)) addEdge({ from: file, to: f, rel: 'tests', confidence: 'INFERRED', score: 0.95, evidence: `${file} imports it` });
    // Paths written in the code, as for JavaScript.
    const seenRef = new Set();
    for (const st of sc.strings) {
      const v = st.v.trim();
      if (v.length < 3 || v.length > 200 || !v.includes('/') && !v.includes('.')) continue;
      const cands = [normalizePath(v.replace(/^\.\//, '')), v.startsWith('.') ? normalizePath(`${dirOf(file)}/${v}`) : null];
      for (const c of cands) {
        if (!c || c === file || !has(c) || importedFiles.has(c) || seenRef.has(c)) continue;
        seenRef.add(c);
        addEdge({ from: file, to: c, rel: 'refers_to', confidence: 'INFERRED', score: 0.75, evidence: `${file}:${st.line}` });
        if (test && !isTestFile(c) && (isScannable(c) || isPython(c))) addEdge({ from: file, to: c, rel: 'tests', confidence: 'INFERRED', score: 0.75, evidence: `${file}:${st.line} names it` });
      }
    }
    for (const p of sc.problems) problems.push(`${file}: could not be read fully (${p})`);
  }
}
const tally = (xs, key) => { const o = {}; for (const x of xs) { const k = key(x); o[k] = (o[k] || 0) + 1; } return o; };

/** Every rule a map must keep before it is written: → [error]. Empty means good. */
function validateMap(g) {
  const errs = [];
  if (!g || g.schema !== MAP_SCHEMA) return ['not an aisle-map'];
  if (g.schema_version !== MAP_SCHEMA_VERSION) errs.push(`schema_version ${g.schema_version} is not ${MAP_SCHEMA_VERSION}`);
  if (g.directed !== true) errs.push('the map must be directed');
  const ids = new Set();
  for (const n of g.nodes || []) {
    if (!n.id || ids.has(n.id)) errs.push(`node id ${JSON.stringify(n.id)} is empty or used twice`);
    ids.add(n.id);
    if (!NODE_KINDS.includes(n.kind)) errs.push(`node ${n.id} has kind ${n.kind}`);
  }
  if (!ids.has('goal')) errs.push('the map has no goal node');
  for (const e of g.edges || []) {
    if (!RELATIONS.includes(e.rel)) errs.push(`edge ${e.from} → ${e.to} has relation ${e.rel}`);
    if (!ids.has(e.from) || !ids.has(e.to)) errs.push(`edge ${e.from} → ${e.to} (${e.rel}) has an end that is not a node`);
    if (!CONFIDENCES.includes(e.confidence)) errs.push(`edge ${e.from} → ${e.to} has confidence ${e.confidence}`);
    if (e.confidence === 'INFERRED' && !ALLOWED_SCORES.includes(e.score)) errs.push(`edge ${e.from} → ${e.to} is INFERRED with score ${e.score}`);
    if (e.confidence === 'EXTRACTED' && e.score !== undefined) errs.push(`edge ${e.from} → ${e.to} is EXTRACTED with a score`);
  }
  return errs.slice(0, 50);
}

// ---------------------------------------------------------------- reading the map

/** The node index a reader needs: by id, the edges out of and into each node, and each node's parent. */
function indexMap(g) {
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const out = new Map(), into = new Map(), parent = new Map();
  for (const e of g.edges) {
    (out.get(e.from) || out.set(e.from, []).get(e.from)).push(e);
    (into.get(e.to) || into.set(e.to, []).get(e.to)).push(e);
    if (e.rel === 'contains' && !parent.has(e.to)) parent.set(e.to, e.from);
  }
  return { byId, out, into, parent };
}

// ---------------------------------------------------------------- the report

/**
 * The map's numbers that matter for the goal: coverage by confidence, the gaps, AO's own rules. `own`: the map is AO's own,
 * so its research/ scripts are counted apart, its gaps are its JavaScript and its engine's rule is checked; false (job mm2)
 * for any other project, whose code is all counted, in every language, and none of whose folders means anything here.
 */
function mapFacts(g, { own = true } = {}) {
  const ix = indexMap(g);
  const files = g.nodes.filter((n) => n.kind === 'file');
  // The product's own code, apart from research scripts (each serves a decision's study, not a job) and tests.
  const isResearch = (n) => own && n.id.startsWith('research/');
  const code = files.filter((n) => n.role === 'code' && !isResearch(n));
  const research = files.filter((n) => n.role === 'code' && isResearch(n));
  const tests = files.filter((n) => n.role === 'test');
  const js = code.filter((n) => n.lang === 'js');
  const py = code.filter((n) => n.lang === 'py');
  const read = code.filter((n) => isScannable(n.id) || isPython(n.id));
  const best = (n) => (n.jobs?.[0] ? (n.jobs[0].confidence === 'EXTRACTED' ? 'EXTRACTED' : `INFERRED ${n.jobs[0].score}`) : 'none');
  const coverage = (xs) => { const t = tally(xs, best); return { total: xs.length, tied: xs.filter((n) => n.jobs?.length).length, byBest: t }; };
  const jobs = g.nodes.filter((n) => n.kind === 'job');
  const jobFiles = new Map(jobs.map((j) => [j.id, 0]));
  for (const e of g.edges) if (e.rel === 'serves') jobFiles.set(e.to, (jobFiles.get(e.to) || 0) + 1);
  const engineBreaks = [];
  if (own) for (const e of g.edges) {
    if (e.rel !== 'imports' || !e.from.startsWith('engine/')) continue;
    if (e.to.startsWith('pkg:') ? e.to !== 'pkg:node:crypto' : !e.to.startsWith('engine/')) engineBreaks.push(`${e.from} imports ${e.to.replace(/^pkg:/, '')} (${e.evidence})`);
  }
  const tested = new Set(g.edges.filter((e) => e.rel === 'tests').map((e) => e.to));
  const untested = (own ? js.filter((n) => /^(engine|server|tools)\//.test(n.id)) : read).filter((n) => !tested.has(n.id));
  const partnerCount = new Map();
  const ours = (id) => ['code', 'test'].includes(ix.byId.get(id)?.role);
  for (const e of g.edges) if (e.rel === 'changes_with' && ours(e.to)) partnerCount.set(e.to, (partnerCount.get(e.to) || 0) + 1);
  const byFolder = {};
  for (const n of code) { const top = n.id.split('/')[0]; const b = (byFolder[top] ||= { total: 0, tied: 0 }); b.total++; if (n.jobs?.length) b.tied++; }
  return {
    coverage: { code: coverage(code), js: coverage(js), py: coverage(py), research: coverage(research), tests: coverage(tests), byFolder },
    gaps: (own ? js : code).filter((n) => !n.jobs?.length).sort((a, b) => (b.bytes || 0) - (a.bytes || 0)),
    jobsNoFile: jobs.filter((j) => !jobFiles.get(j.id)),
    topFiles: files.filter((n) => n.jobs?.length).sort((a, b) => b.jobs.length - a.jobs.length || (a.id < b.id ? -1 : 1)).slice(0, 10),
    topJobs: jobs.map((j) => ({ j, n: jobFiles.get(j.id) || 0 })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 10),
    engineBreaks, read: read.length, untested, cycles: importCycles(g, ix),
    hubs: [...partnerCount].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10),
    ix,
  };
}

/** Groups of files that import each other in a ring (Tarjan's strongly connected parts, size 2 or more). */
function importCycles(g, ix = indexMap(g)) {
  const files = g.nodes.filter((n) => n.kind === 'file').map((n) => n.id);
  const next = (id) => (ix.out.get(id) || []).filter((e) => e.rel === 'imports' && !e.to.startsWith('pkg:')).map((e) => e.to);
  let index = 0;
  const idx = new Map(), low = new Map(), on = new Set(), stack = [], out = [];
  const strong = (v) => {
    // Iterative, so a long chain of imports cannot overflow the call stack.
    const work = [[v, 0]];
    idx.set(v, index); low.set(v, index); index++; stack.push(v); on.add(v);
    while (work.length) {
      const top = work[work.length - 1];
      const [u, i] = top;
      const ns = next(u);
      if (i < ns.length) {
        top[1]++;
        const w = ns[i];
        if (!idx.has(w)) { idx.set(w, index); low.set(w, index); index++; stack.push(w); on.add(w); work.push([w, 0]); }
        else if (on.has(w)) low.set(u, Math.min(low.get(u), idx.get(w)));
      } else {
        work.pop();
        if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(u))); }
        if (low.get(u) === idx.get(u)) {
          const comp = [];
          let w;
          do { w = stack.pop(); on.delete(w); comp.push(w); } while (w !== u);
          if (comp.length > 1) out.push(comp.sort());
        }
      }
    }
  };
  for (const f of files) if (!idx.has(f)) strong(f);
  return out;
}

return { isCode, isScannable, isPython, mapFacts, jobLines, buildMap, validateMap };
})();

// ================ the start
// What the first half takes from the parts above, and the program started, unless a test imports this file.
const { HELP_LINE } = engineHelp;
const { joinPlan } = enginePlan;
const { sizeText, MAP_FILE_MAX_BYTES } = engineView;
const { isScannable, isPython, jobLines, buildMap, validateMap, isCode, mapFacts } = engineMap;
if (isMain) process.exitCode = main(process.argv.slice(2));
