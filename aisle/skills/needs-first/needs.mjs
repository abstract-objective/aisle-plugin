#!/usr/bin/env node
// needs-first (job nf1): before the first job of a new project, one short page with everything that only its owner can
// give: an account, a payment, a paper from an office, somebody's consent, a decision, facts only they know. Asked late,
// each of them stops the build. needs.json beside this file is the checked list behind the page, by kind of project, each
// fact with the page it stands on and the day it was read.
//   node needs.mjs list --kind booking[,shop]                     the checked list for those kinds, and the picks file to write
//   node needs.mjs fill --dir <folder> --picks <file> [--dry]     each picked line into aisle/PLAN.md, with its card
//   node needs.mjs page --dir <folder>                            the page as the owner reads it
//   node needs.mjs answer --dir <folder> <number> later [--on <day>] [--why "..."] [--dry]
//   node needs.mjs answer --dir <folder> <number> none [--instead "<the other way>" | --park] [--why "..."] [--dry]
//   node needs.mjs answer --dir <folder> <number> done --seen "<what you saw>" [--dry]
//   node needs.mjs answer --dir <folder> <number> open [--dry]    takes an answer back, with what it changed in other jobs
//   node needs.mjs check --dir <folder>                           what the page and the plan still miss
// No second system: a line of the page is a job of the owner's in aisle/PLAN.md (type wall, its act in held: with
// "(who: <name>)", its kind in wall:) and its card aisle/missions/<id>.md, which the room draws and the owner's list reads.
// The page is printed from those two, so the three can't say different things. It never overwrites a card, changes only the
// plan lines it names, opens no connection, and refuses a text or an address in which it finds a key, a password, a card's or a
// bank's number or a mail address: the room keeps all of it.
// It runs in other people's projects, where the AO engine is not, so it has its own small reader; test/needs-first.test.mjs
// holds what it writes to the engine's own readers (parsePlan, checkGoalTree, cardProblems, trueList).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { goalLineWhole } from '../bring-project/gap-check.mjs';

/** The most lines on a small project's page, and on any page (a large one says why in the picks' "large"). */
export const MOST = 7;
export const MOST_LARGE = 12;
/** The most words of one line as the page prints it, its web address aside: the rest goes into the steps' hints. */
export const LINE_WORDS = 70;
/** What each further need in one line may add: it brings its own price. */
const MORE_WORDS = 30;
/** The most characters of a reason why something is not asked. */
const NO_MOST = 60;
/** A price or a wait read longer ago than this is read again before it is quoted. */
export const STALE_DAYS = 60;
/** When a line is asked: the word in the picks, the card's urgency, the page's heading. */
export const ASK = {
  today: { urgency: 'now', head: 'Today' },
  week: { urgency: 'next', head: 'This week' },
  live: { urgency: 'later', head: 'Only when you want to go live' },
};
const ASK_OF = { now: 'today', next: 'week', later: 'live' };
/** A line for later comes up by itself after so many days when no job it comes after is named. */
const LIVE_DAYS = 14;
/** What a line takes of the assistant's own time: one look that the thing is there. A plan whose every open job says its hours can be read as a small one. */
const LOOK_HOURS = 0.1;
const WALLS = ['hands', 'money', 'consent', 'live', 'delete', 'rule', 'judgment'];

export const readNeeds = (file = join(dirname(fileURLToPath(import.meta.url)), 'needs.json')) => JSON.parse(readFileSync(file, 'utf8'));

const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** A text for a line of the plan, whose fields a bar parts: a bar in it would begin a field of its own ("Prices | status done"). */
const inLine = (s) => flat(s).replace(/\s*\|\s*/g, ', ').replace(/^, |, $/g, '');
/** So many of the things not asked are named on the page; the plan names them all. */
const NO_SHOWN = 5;
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? '')) && new Date(Date.parse(`${s}T00:00:00Z`) || 0).toISOString().slice(0, 10) === s;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const daysFrom = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const big = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** Words that end in one full stop, whatever they ended in. */
const stop = (s) => `${flat(s).replace(/[.;,\s]+$/, '')}.`;

// ---------------------------------------------------------------- the plan, as far as this tool needs it

const NODE = /^(\s*(?:(?:[-*+]|\d+[.)])\s+)?)(Owner|Overseer|Domain|Sub[- ]?domain|Job)\b\s*([^:|]*?)\s*:\s*(.*)$/i;
const KIND = { owner: 'Owner', overseer: 'Overseer', domain: 'Domain', subdomain: 'Sub-domain', job: 'Job' };

/** A row's fields, cut where AIsle cuts them (engine/aisle/plan.mjs splitFields): at a "|" with a blank on both sides, and at any "|" before the name of an older field. */
const AHEAD = /^(?:owner|agent|status|priority|dept|blocks|done when)\b/i;
function cutRow(s) {
  const out = [];
  let from = 0;
  for (let i = s.indexOf('|'); i >= 0; i = s.indexOf('|', i + 1)) {
    let a = i, b = i + 1;
    while (a > from && /\s/.test(s[a - 1])) a--;
    while (b < s.length && /\s/.test(s[b])) b++;
    if (!(a < i && b > i + 1) && !AHEAD.test(s.slice(b, b + 12))) continue;
    out.push(s.slice(from, a));
    from = b; i = b - 1;
  }
  return [...out, s.slice(from)];
}
/** PLAN.md's text → { lines, eol, nodes }, each node with its line's index, its fields in order, and its parent. */
export function readPlan(text) {
  const src = String(text ?? '');
  const lines = src.split(/\r?\n/);
  const nodes = [];
  const stack = [];
  lines.forEach((raw, i) => {
    const m = NODE.exec(raw);
    if (!m) return;
    const parts = cutRow(m[4]);
    const last = parts.findIndex((p, k) => k > 0 && /^done when(?![\w-])/i.test(p));
    if (last > 0 && last < parts.length - 1) parts.splice(last, parts.length, parts.slice(last).join(' | '));
    const kind = KIND[m[2].toLowerCase().replace(/[- ]/g, '')];
    const indent = indentOf(m[1]);
    const node = { i, kind, id: kind === 'Job' ? m[3].trim() : '', head: raw.slice(0, raw.length - m[4].length), parts, was: parts.join(' | '), indent, parent: null };
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    node.parent = stack.at(-1) || null;
    stack.push(node);
    nodes.push(node);
  });
  const jobs = nodes.filter((n) => n.kind === 'Job');
  const titles = new Map(jobs.map((n) => [n.id, n.parts[0]]));
  for (const n of jobs) n.titles = titles;
  return { lines, eol: src.includes('\r\n') ? '\r\n' : '\n', nodes, jobs, owner: nodes.find((n) => n.kind === 'Owner') || null };
}
const fieldRe = (name) => new RegExp(`^${name}(?![\\w-])\\s*:?\\s*${name === 'step' ? '(\\S*)' : '(.*)'}$`, 'i');
/** Where a node has a field: of two equal ones the last counts, as it does in AIsle. 0 when it has none. */
const fieldAt = (n, name) => { const re = fieldRe(name); for (let k = n.parts.length - 1; k > 0; k--) if (re.test(n.parts[k])) return k; return 0; };
/** A node's field, '' when it has none. */
export const field = (n, name) => fieldRe(name).exec(n.parts[fieldAt(n, name) || -1] ?? '')?.[1].trim() ?? '';
/** Sets a field of a node, or takes it off (value null). A new one goes before "Blocks", the format's last but one. */
function setField(n, name, value) {
  if (value === null) { for (let k = fieldAt(n, name); k; k = fieldAt(n, name)) n.parts.splice(k, 1); return; }
  const at = fieldAt(n, name);
  const said = /^(owner|agent|status|priority|type|step)$/i.test(name) ? `${name} ${value}` : `${name}: ${value}`;
  if (at > 0) { n.parts[at] = said; return; }
  const before = n.parts.findIndex((p, k) => k > 0 && /^(blocks|done when)(?![\w-])/i.test(p));
  n.parts.splice(before > 0 ? before : n.parts.length, 0, said);
}
const writeBack = (plan, n) => { if (n.parts.join(' | ') !== n.was) plan.lines[n.i] = n.head + n.parts.join(' | '); };
const NO_BLOCKER = /^(?:(?:none|nothing|nobody|no one)(?: yet| now| so far)?|[-–—]|n\/a|no)[.!]*$/i;
const folded = (s) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/^(?:the|an?) /, '')} `;
/** The ids one item of a Blocks field names, null when it is words: "b1", "b1 and w2", "job b1", "b1 (its title)". A word that is no job of the plan counts with a digit in it only. */
function idsOf(item, titles) {
  const ids = [];
  for (const piece of item.split(/\s+(?:and|&|\+)\s+/i)) {
    const m = /^(?:job )?([^\s()]+)(?: \(([^()]*)\))?$/i.exec(piece);
    const title = m && titles.get(m[1]);
    if (!m || (m[2] === undefined ? title === undefined && !/\d/.test(m[1]) : title === undefined || !folded(m[2]).trim() || !folded(title).includes(folded(m[2])))) return null;
    ids.push(m[1]);
  }
  return ids;
}
/** A job's Blocks taken apart as the engine does, at each "," and ";" → [{ sep, text, ids }], `ids` null for words. A wall's words run to the end. */
function blockItems(n) {
  let wall = false;
  return [...`,${field(n, 'blocks')}`.matchAll(/([,;])([^,;]*)/g)].map(([, sep, t]) => ({ sep, text: flat(t) })).filter((x) => x.text && !NO_BLOCKER.test(x.text)).map((x) => {
    wall ||= WALL.test(x.text);
    return { ...x, ids: wall && /\s/.test(x.text) ? null : idsOf(x.text, n.titles) };
  });
}
const WALL = /^wall\s*:/i;
/** The ids a job waits for, as they are written, and the words that stand beside them ("wall: a yes to the price (who: Dana)"). */
export const blockedBy = (n) => [...new Set(blockItems(n).flatMap((x) => x.ids || []))];
// What this tool itself writes there when the owner has not got something. Each note names the line or the job by its id, and after it the ids that stand in its place meanwhile.
const INSTEAD = /^instead of "[^"]*" \(([^()\s]+)\)(?: after ([^:]*?))?: /, WITHOUT = /^goes on without "[^"]*" \([^()\s]+\)/, CAME = /^came after "[^"]*" \(([^()\s]+)\)$/;
/** One job of "goes on without ...": "A deposit by card" (b2) after b1 and b4. */
const ONE = /"[^"]*" \(([^()\s]+)\)(?: after (.*?))?(?= and "|$)/g;
const afterIds = (ids) => (ids.length ? ` after ${ids.join(' and ')}` : ''), idList = (s) => (s || '').split(' and ').filter(Boolean);
/** The notes of one item of a Blocks field → [{ kind, id, put, words }], none for somebody else's words. */
function notesIn(s) {
  const way = INSTEAD.exec(s), came = CAME.exec(s);
  if (way) return [{ kind: 'instead', id: way[1], put: idList(way[2]), words: s.slice(way[0].length) }];
  if (came) return [{ kind: 'came', id: came[1], put: [], words: '' }];
  return WITHOUT.test(s) ? [...s.matchAll(ONE)].map((m) => ({ kind: 'without', id: m[1], put: idList(m[2]), words: '' })) : [];
}
/** The words that somebody else wrote there: a wall, a person, a remark. */
const blockWords = (n) => blockItems(n).filter((x) => !x.ids && !notesIn(x.text).length).map((x) => x.text).join(', ');
const waitItems = (n) => field(n, 'waits').split(/[,;]/).map(flat).filter((x) => x && !/^(?:none|-|n\/a)$/i.test(x));
const JOB_WAIT = /^job\s+([A-Za-z0-9][A-Za-z0-9._#-]{0,35})$/i;
/** All the ids a job waits for: those of its Blocks and of its "waits: job b1", which hold it alike. */
const waitsFor = (n) => [...new Set([...blockedBy(n), ...waitItems(n).map((w) => JOB_WAIT.exec(w)?.[1]).filter(Boolean)])].filter((id) => id !== n.id);
/** The last day a job waits for, '' with none. */
const waitDay = (n) => waitItems(n).map((w) => /^date\s+(\d{4}-\d{2}-\d{2})$/i.exec(w)?.[1]).filter(isDay).sort().at(-1) || '';
/** What else its "waits:" says: a wall, or words the engine can't read. They hold the job until somebody mends them. */
const waitWalls = (n) => waitItems(n).filter((w) => !JOB_WAIT.test(w) && !/^D\d{1,5}$/.test(w) && !isDay(/^date\s+(\S+)$/i.exec(w)?.[1]));
/** Words as one item of a Blocks field: none of the marks at which the engine would cut them. */
const oneItem = (s) => flat(s).split(/\s*[,;|]\s*/).filter(Boolean).join(' / ');
/** A job as a note names it: its title for people, its id for the way back. */
const titled = (n) => `"${oneItem(n.parts[0]).replace(/"/g, "'")}" (${n.id})`;
/**
 * A job's row with the ids that it waits for now (`ids`) and the tool's notes beside them (`notes`; `called`: how a note names a job). What is right already stays
 * as it stands, and so do somebody else's words; an id that goes makes room for what its note puts in its place; a new note comes in front of a wall's words.
 */
function setWaits(n, ids, notes, called) {
  const want = new Set(ids), had = new Set(), was = blockItems(n), out = [], noted = new Map(notes.map((x) => [x.id, x])), written = new Set();
  const waits = waitItems(n), jobIn = (w) => JOB_WAIT.exec(w)?.[1], kept = waits.filter((w) => !jobIn(w) || want.has(jobIn(w))), inWaits = new Set(kept.map(jobIn));
  const take = (list) => list.filter((id) => want.has(id) && !inWaits.has(id) && !had.has(id) && had.add(id)).map((id) => ({ sep: ',', text: id, ids: [id] }));
  const textOf = (list) => (list[0].kind === 'without' ? `goes on without ${list.map((x) => `${called(x.id)}${afterIds(x.put)}`).join(' and ')}`
    : list[0].kind === 'came' ? `came after ${called(list[0].id)}` : `instead of ${called(list[0].id)}${afterIds(list[0].put)}: ${list[0].words}`);
  for (const x of was) {
    const mine = x.ids ? [] : notesIn(x.text);
    if (x.ids?.every((id) => want.has(id) && !had.has(id))) { for (const id of x.ids) had.add(id); out.push(x); }
    else if (x.ids) out.push(...take(x.ids.flatMap((id) => (want.has(id) ? [id] : noted.get(id)?.put || []))));
    else if (!mine.length) out.push(x);
    else {
      const now = mine.map((m) => noted.get(m.id)).filter((y) => y && y.kind === mine[0].kind && !written.has(y.id));
      for (const y of now) written.add(y.id);
      if (now.length === mine.length && now.every((y, i) => sameNote(y, mine[i]))) out.push(x);
      else if (now.length) out.push({ ...x, text: textOf(now) });
    }
  }
  const at = (test) => { const i = out.findIndex(test); return i < 0 ? out.length : i; };
  out.splice(at((x) => !x.ids), 0, ...take(ids));
  const fresh = notes.filter((x) => !written.has(x.id)), lacking = fresh.filter((x) => x.kind === 'without');
  const more = [...fresh.filter((x) => x.kind !== 'without').map((x) => [x]), ...(lacking.length ? [lacking] : [])].map((list) => ({ sep: ';', text: textOf(list) }));
  if (more.length) { const i = at((x) => WALL.test(x.text)); if (out[i]) out[i] = { ...out[i], sep: ';' }; out.splice(i, 0, ...more); }
  if (out.length !== was.length || out.some((x, i) => x !== was[i])) {
    if (!out[0]?.ids) { if (out[0]) out[0] = { ...out[0], sep: ';' }; out.unshift({ text: 'none' }); }
    setField(n, 'Blocks', out.map((x, i) => (i ? `${x.sep} ${x.text}` : x.text)).join(''));
  }
  if (kept.length !== waits.length) setField(n, 'waits', kept.join(', ') || null);
}
const sameNote = (a, b) => a.kind === b.kind && a.id === b.id && a.put.join() === b.put.join() && a.words === b.words;
/** A job's status as the engine reads it (plan.mjs normaliseStatus), and its "closed:" (readClosed). */
const statusOf = (n) => { const s = low(field(n, 'status')).replace(/[\s._-]+/g, ' ').trim(); return /^(?:done|completed?|finished)$/.test(s) ? 'done' : /^(?:in progress|doing|started|working)$/.test(s) ? 'in progress' : /^blocked(?: |$)/.test(s) ? 'blocked' : 'not started'; };
const isClosed = (n) => /^(?:dropped|duplicate\s+of\s+\S+?|superseded\s+by\s+\S+?)\s*[,;:]\s*\S/i.test(field(n, 'closed'));
const isOver = (n) => statusOf(n) === 'done' || isClosed(n);
const isWall = (n) => /^wall$/i.test(field(n, 'type'));
const isAside = (n) => !isOver(n) && /^shelf$/i.test(field(n, 'step'));
const isOpen = (n) => !isOver(n) && !isAside(n);
const low = (s) => String(s).toLowerCase();
/** What a job still comes after, in words, as the engine counts it: a job that is not over (one on the shelf is not), and an id as written that is in neither the plan nor its archive (`done`). */
const stillBefore = (plan, n, done) => [...waitsFor(n).map((id) => [id, plan.jobs.find((j) => j.id === id)])
  .filter(([id, j]) => (j ? !isOver(j) : !done.includes(id))).map(([id, j]) => (j ? `"${j.parts[0]}"` : id)), ...waitWalls(n)];
/** What holds a job now: jobs and lines before it, a day, a person in its own words → [] when it can start. */
const holdsOf = (plan, n, today, done) => [...stillBefore(plan, n, done), ...(waitDay(n) > today ? [waitDay(n)] : []), ...(/\(who:|\bwall\s*:/i.test(blockWords(n)) ? [blockWords(n)] : []), ...(field(n, 'held') ? [field(n, 'held')] : [])];
/** Can the building go on? The open jobs that are no line and no look of the owner's: `any`, whether one runs or can start (`goes`), and else those held by nothing but lines and days (`first`); `unwritten`: the plan has lines only. */
function canGoOn(plan, lines, today, done) {
  const line = new Map(lines.map((l) => [l.node.id, l]));
  const jobs = plan.jobs.filter((j) => isOpen(j) && !line.has(j.id) && !/^(?:wall|to-see)$/i.test(field(j, 'type')));
  const goes = jobs.some((j) => /^in progress$/i.test(statusOf(j)) || !holdsOf(plan, j, today, done).length);
  return { any: jobs.length > 0, unwritten: !plan.jobs.some((j) => !line.has(j.id)), goes, first: goes ? [] : jobs.filter((j) => waitsFor(j).every((b) => line.has(b) || !plan.jobs.some((k) => k.id === b && !isOver(k)))) };
}
const indentOf = (raw) => /^\s*/.exec(raw)[0].replace(/\t/g, '    ').length;
/** The place after a node and the notes under it, by the engine's own rule (all that stands deeper, blank lines aside): a new line put right after the node would take them. */
function endOf(plan, n) {
  let end = n.i + 1;
  for (let k = end; k < plan.lines.length; k++) {
    const raw = plan.lines[k];
    if (!raw.trim()) continue;
    if (NODE.test(raw) || indentOf(raw) <= n.indent) break;
    end = k + 1;
  }
  return end;
}

// ---------------------------------------------------------------- the card

/** aisle/missions/<id>.md → { title, fields (names in lower case), steps: [{ do, open, hint }] }. */
export function readCard(text) {
  const out = { title: '', fields: {}, steps: [], rows: String(text ?? '').split(/\r?\n/) };
  let steps = false;
  for (const raw of out.rows) {
    const h = /^#\s+(?:[\w.-]+:\s*)?(.*)$/.exec(raw);
    if (h && !out.title) { out.title = h[1].trim(); continue; }
    const s = steps && /^\s*\d+\.\s+(.*)$/.exec(raw);
    if (s) { const o = /\s*\(open:\s*(\S+?)\)\s*$/.exec(s[1]); out.steps.push({ do: s[1].replace(/\s*\(open:\s*\S+?\)\s*$/, ''), open: o?.[1] || '', hint: '' }); continue; }
    const hint = steps && /^\s*\|\s*(.*?)\s*\|\s*$/.exec(raw);
    if (hint && out.steps.length) { out.steps.at(-1).hint = hint[1]; continue; }
    const f = /^\s*-\s+([A-Za-z][A-Za-z ]{1,30}?)\s*:\s*(.*)$/.exec(raw);
    if (!f) continue;
    steps = f[1].toLowerCase() === 'steps';
    if (!steps) out.fields[f[1].toLowerCase()] = f[2].trim();
  }
  return out;
}
/** The new lines of a line's card. */
export function cardText(id, l) {
  const rows = [
    ['Urgency', ASK[l.ask].urgency], ['Cost', costText(l)], ['Need', l.needs.join(', ')], ['Why', l.why], ['By', l.by], ['Wait', l.wait],
    ['Who else', l.yes], ['Meanwhile', l.without], ['Without it', `${l.none.covers}: ${l.none.way}`], ['Key', l.key],
    ['Read', l.read.map(([day, pages]) => `${day}: ${pages.join(' ')}`).join('; ')], ['Guess', l.guess.join(', ')], ['Done when', l.done],
  ].filter(([, v]) => v);
  const steps = l.steps.flatMap((s, i) => [`  ${i + 1}. ${flat(s.do)}${s.open ? ` (open: ${s.open})` : ''}`, ...(s.hint ? [`     | ${flat(s.hint)} |`] : [])]);
  return `# ${id}: ${l.title}\n\n${rows.map(([k, v]) => `- ${k}: ${flat(v)}`).join('\n')}\n- Steps:\n${steps.join('\n')}\n`;
}

// ---------------------------------------------------------------- what a line may not hold

/** What machines mint, by a beginning or a place that says so. */
const KEY_SHAPES = [/\b(?:sk|rk|pk)[-_](?:live|test|ant|proj)[-_][\w-]{12,}/, /\b[a-z]{2,8}_(?:live|test|prod|sandbox|sdbx)_(?=\w*\d)\w{12,}/i, /\bsk-[\w-]{20,}/, /\bA[KS]IA[0-9A-Z]{16}\b/, /\b(?:aisle|watch|inv)_[\w-]{16,}/, /\bgh[pousr]_\w{20,}/, /\bgithub_pat_\w{20,}/, /\bglpat-[\w-]{20,}/, /\b(?:npm|hf)_\w{30,}/, /\bwhsec_\w{12,}/, /\bre_(?=\w*\d)\w{16,}/, /\bAIza[\w-]{30,}/,
  /\b(?:xox[abprs]|GOCSPX)-[\w-]{10,}/, /\beyJ[\w-]{16,}\.[\w-]{8,}/, /-----BEGIN [A-Z ]*PRIVATE KEY/, /(?<!\d)\d{8,10}:[\w-]{30,}/, /\b(?:Basic|Bearer)\s+(?=\S*[\d=])[\w+/=.-]{12,}/, /\b(?=[A-Z0-9-]*\d)(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{4,6}(?:-[A-Z0-9]{4,6}){3,}\b/, /:\/\/[^\s/@:]+:[^\s/@]+@/,
  /\b(?:hooks\.slack\.com\/(?:services|workflows|triggers)|discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+)\/\S{12,}/, /\b(?:chat\.whatsapp\.com\/|discord\.gg\/|t\.me\/(?:\+|joinchat\/))[\w-]{8,}/, /\/shared_invite\/\S{8,}/, /\/(?:reset|verify|activate|magic|invite|join|private)[/-](?=[\w-]*\d)[\w-]{16,}/];
const kindAt = (c) => (/\d/.test(c) ? 0 : /[a-z]/.test(c) ? 1 : 2);
/** Is a run of letters and digits a machine's? Its kinds of character change all the time; a word, a date or a number has few changes. A commit's and a file's own number (40 and 64 of 0-9a-f) opens nothing. */
const minted = (r) => r.length >= 16 && /\d/.test(r) && /[A-Za-z]/.test(r) && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(r) && [...r].filter((c, i) => i && kindAt(c) !== kindAt(r[i - 1])).length >= 0.35 * (r.length - 1);
/** The names in an address whose value opens something: ?key=, &X-Amz-Signature=; a short "code" is a coupon's. */
const OPENS = /(?:key|token|secret|(?:^|[_-])(?:sig|signature|auth|authorization|credential|sid|jwt|invite))$/i;
const OPENS_LONG = /(?:^|[_-])(?:code|session|state|ticket)$/i;
/** A place kept free for a secret ("<yours>", "${KEY}", "..."), the page it is to be had on, or the name it goes under (STRIPE_KEY). */
const FREE = /^["'“”‘’«»`*(]*(?:https?:|[<[{…•]|\.\.|\$\{?[A-Z_]+\}?(?!\w)|%[37]B|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?![\w!]))/i;
const PASSWORD = '(?:passwor[dt]e?|passwd|pass[ -]?(?:code|phrase)|(?:seed|recovery|mnemonic)[ -](?:phrase|words)|(?<![\\p{L}\\d])(?:pwd?|kennwort|mot de passe|mdp|contrase[nñ]a|senha|has[lł]o|wachtwoord|l[oö]senord|пароль)(?!\\p{L}))';
/** Words after "the password is" with which an ordinary sentence goes on; after one of STATE it ends there or goes on with one of these. */
const GOES_ON = /^(?:in|on|at|with|by|from|for|under|behind|inside|as|to|the|an?|your|my|our|his|her|their|its|one|some(?:thing|one|body|where)|any(?:thing|one|body)?|what(?:ever)?|that|this|only|never|not|no|nobody|nothing|none|neither|both|either|all|up|you|I|we|they|he|she|it|who|when(?:ever)?|where|how|why|because|if|until|unless|than|and|or|but|so|too|also|there|here|elsewhere|everywhere|today|tomorrow|again|once|twice|enough|yet|anyway|first|later|before|after|about|at least|more|longer|between|like|per)$/i;
const SKIP = /^(?:now|currently|still|just|simply|really|always|already|also|then|usually|probably|actually|very|quite|too|much)$/i;
const STATE = /^(?:[a-z]{2,}ed|set|reset|kept|sent|given|made|put|chosen|hidden|written|forgotten|broken|known|unknown|gone|lost|safe|secret|private|correct|right|wrong|ready|new|old|other|different|same|long|short|strong|weak|empty|missing|mandatory|optional|important|necessary|personal|temporary|permanent|public|valid|invalid|better|harder|easier|yours|mine|ours|theirs|hers)$/;
const odd = (w) => /[a-z]/i.test(w) && (/\d/.test(w) || /[!#$%^&*+=?@~]/.test(w));
const bare = (w) => w.replace(/^["'“”‘’«»`*_~([{]+/, '').replace(/["'“”‘’«»`*_~)\]},.;:]+$/, '');
/** Is a password told after these words' "is", ":" or "to"? What an ordinary sentence says there is known by its first word or two; anything else is taken for the password. */
function told(after, colon) {
  if (FREE.test(after.trim())) return false;
  const words = after.split(/\s+/).filter((w) => bare(w));
  while (words.length && SKIP.test(bare(words[0]))) words.shift();
  const [a, b] = [0, 1].map((i) => bare(bare(words[i] || '').replace(/[!?]+$/, '')));
  if (!a || GOES_ON.test(a) || (b && /^\p{L}+['’]s$/u.test(a)) || (colon && /^(?:choose|pick|type|set|make|ask|see|minimum)$/i.test(a))) return false;
  if (/^(?:\d[\d+–-]*(?:[a-z]+)?|\w+teen|eight|nine|ten|eleven|twelve)$/i.test(a) && /\b(?:characters?|letters?|digits?|signs?|words?|long)\b/i.test(after)) return false;
  if (STATE.test(a) && (!b || /[,:)!?]$/.test(words[0]) || GOES_ON.test(b) || SKIP.test(b) || STATE.test(b))) return false;
  return a.length >= 3;
}
/** What links a password's name to the password: ":", "=", an arrow, a dash, "is" (in a few languages), "to" after a word like "changed". */
const LINK = /(:|=|→|(?<=\s)[-–]>?(?=\s))|(?<=\s)(?:is|was|are|were|be|been|became|becomes|reads|ist|lautet|est|es|è|jest|är)(?=[\s:])|^['’]s(?=\s)|(?<=\s)(to)(?=\s)/gu;
/** A PIN: always in capitals ("the PINs"); in small letters where it is not a map's, a badge's or what is done to a page ("pin it to the wall"). */
const PIN = '(?<!\\p{L})PINs?(?!\\p{L})', PIN_SMALL = '(?<![\\p{L}\\d-]|\\b(?:map|location|drop a|enamel|lapel|safety|hair|bowling) )pins?(?!-?\\p{L}| (?:the|it|them|this|these|those|a|an|up|down|on (?:the|a) map|for each|per)\\b)';
/** And its digits anywhere behind it in the sentence; behind any other "pin" only where it "is" them. A day is none. */
const PIN_DIGITS = '(?<!\\d|\\d-)\\d{4,8}(?!\\d|-\\d)';
const PIN_TOLD = [/(?<!\p{L})PIN(?:s|[ -]?codes?)?(?!\p{L})\W{0,3}(?:is|was|no|number|nr)?\W{0,3}\d{2,}[ -]?\d{2,}(?!\d|\s?(?:[€$£%]|(?:euros?|dollars?|pounds|francs|crowns)\b))/u, /(?<!\p{L})pin[ -]?codes?(?!\p{L})\W{0,3}(?:is|was|no|number|nr)?\W{0,3}\d{2,}[ -]?\d{2,}(?!\d|\s?(?:[€$£%]|(?:euros?|dollars?|pounds|francs|crowns)\b))/iu, /(?<!\d|\d-)\d{4,8}\W{0,3}(?:is|was)\W{0,3}(?:the|her|his|their|my|our)?\s*(?:PINs?(?!\p{L})|pin[ -]?codes?(?!\p{L}))/u, new RegExp(`${PIN}[^.;|\\n]*?${PIN_DIGITS}`, 'u'), new RegExp(`${PIN_SMALL}[^.;|\\n]*?${PIN_DIGITS}`, 'iu'), new RegExp(`(?<!\\p{L})pin(?:s|[ -]?codes?)?(?!\\p{L})[^.;|\\n]*?(?:\\b(?:is|are|was|were|code)\\b|[:=])\\W{0,3}${PIN_DIGITS}`, 'iu')];
/** Does a text hold a key or a password? A net for the common mistake, no promise: a password in other words ("it's Bluebird") goes through. */
function holdsSecret(s) {
  if (KEY_SHAPES.some((re) => re.test(s))) return true;
  for (const [, name, v] of s.matchAll(/[?&#;]([\w.-]+)=([^&#\s]+)/g)) {
    const mixed = /\d/.test(v) || (/[a-z]/.test(v) && /[A-Z]/.test(v));
    if (!FREE.test(v) && ((OPENS.test(name) && v.length >= 8 && (mixed || v.length >= 16)) || (OPENS_LONG.test(name) && v.length >= 16 && mixed) || /^(?:password|passwd|pwd?|pass)$/i.test(name) || minted(v.replace(/[^A-Za-z0-9]/g, '')))) return true;
  }
  const t = s.replace(/\bhttps?:\/\/\S+/g, ' https://x ');
  if ((t.match(/[A-Za-z0-9]{16,}/g) || []).some(minted)) return true;
  // A program's own setting: DB_PASSWORD=..., clientSecret: ...; and a key that is said, too short to be known by its shape.
  for (const [, v] of t.matchAll(/(?:pass|pwd|pw|key|token|secret)["']?\s*=\s*["'“]?(\S+)/gi)) if (!FREE.test(v) && bare(v).length >= 4) return true;
  for (const [, name, v] of t.matchAll(/(key|token|secret)["']?(?:\s[^.;:=|\n]{1,40}?)?(?:\s*:|\s(?:is|was)[:\s])\s*["'“`*(]*([\w./-]+)/gi)) if (!FREE.test(v) && ((v.length >= (/secret/i.test(name) ? 6 : 8) && /\d/.test(v) && /[a-z]/i.test(v)) || /^\w{16,}$/.test(v)) && !/^[\w-]+(?:\.[a-z]{2,})+(?:\/|$)|^\d[\d.,/-]*[a-z]{0,2}$/i.test(v)) return true;
  // "The client secret is Abcdefgh": one long word and nothing after it is the secret itself; "secret: Settings > Variables" says where it is.
  for (const [, v] of t.matchAll(/\bsecret(?:\s+is|\s*:)\s*["'“`]?([\p{L}\p{N}_-]{8,})["'”`]?\s*(?:[.,;)]|$)/giu)) if (!FREE.test(v) && !/^[A-Z][A-Z\d]*(?:_[A-Z\d]+)+$/.test(v)) return true;
  // Codes and PINs: short numbers, so the word before them decides.
  if (/\bcv[vc]2?\b\D{0,8}\d{3,4}\b/i.test(t) || PIN_TOLD.some((re) => re.test(t))) return true;
  if (/(?:backup|recovery|one[- ]time|verification|confirmation|log-?in|sign-?in|unlock|alarm|door|safe|entry|security|2fa|sms|wi-?fi)[ -]codes?\b[^.;|\n]{0,24}?(?:\b\d{3,}|\b[A-Z\d]{3,}-[A-Z\d]{3,})/i.test(t) && !/\bcodes?\b[^.;|\n]{0,24}?\b\d+ (?:digits?|characters?|minutes?|times?)\b/i.test(t)) return true;
  if (/(?<!\b(?:postal|post|zip|area|country|dial\w*|error|status|product|bar|qr|source|exit|colou?r|tax|sort|language|currency|discount|coupon|booking|http)[ -]?)\bcode\b(?:\s(?:for|of|to)\s[^.;:|\n]{1,30}?)?\s*(?::|\bis\b)\s*\d{4,8}\b/i.test(t)) return true;
  for (const m of t.matchAll(new RegExp(PASSWORD, 'giu'))) {
    const rest = t.slice(m.index + m[0].length).split(/[.;|](?:\s|$)/)[0], before = t.slice(0, m.index).split(/[.;|](?:\s|$)/).at(-1);
    const clause = rest.split(/,\s/)[0];
    for (const l of clause.matchAll(LINK)) if ((!l[2] || /\b(?:chang|set|updat|turn)\w*\b/i.test(`${before.slice(-40)} ${clause.slice(0, l.index)}`)) && told(rest.slice(l.index + l[0].length).replace(/^\s*:/, ''), Boolean(l[1]))) return true;
    // Beside it: a word with a digit or a mark in it, or one in quotes; before it: "Bluebird! is the password"; anywhere in the sentence: letters and digits mixed.
    const next = /^["'”’)]*\s*(\S+)/.exec(rest)?.[1] || '';
    if (bare(next).length >= 4 && !FREE.test(next) && (odd(bare(next)) || /^\d+$/.test(bare(next)) || /^["“'‘«(]+[A-Z\d]\S*["”'’»)]/.test(next))) return true;
    if (/\S*[!#$%^&*+=?]\S*\s+(?:as|is)\s+(?:the|my|your|our|her|his|their)\s+(?:\w+\s+)?$/i.test(before)) return true;
    for (const w of `${before} ${rest}`.split(/\s+/).map(bare)) if (w.length >= 6 && /\d/.test(w) && /[a-z]{2}/i.test(w) && !/^(?:\d+[-–]?[a-z]+|[a-z]+[-–]\d+|1password|oauth2|sha\d+|argon2\w*|[\w-]+(?:\.[a-z]{2,})+(?:\/\S*)?)$/i.test(w) && !FREE.test(w)) return true;
  }
  if (/\bpass\s*[:=]\s*(?=\S*[a-z])(?=\S*[\d!#$%&*?])\S{6,}/i.test(t)) return true;
  // A name and what opens it, side by side: "login: mira / Bluebird!", "credentials: mira:Bluebird7".
  const pair = /\b(?:log(?:ged)?[ -]?in|sign(?:ed)?[ -]?in|credentials?|creds|user(?:[ -]?name)?)\b[^.;|\n]{0,24}?[\w.-]+\s?(?:[/:]|,?\s+pass\b:?)\s?([^\s/:]{5,})/i.exec(t);
  return Boolean(pair && odd(pair[1]) && !FREE.test(pair[1]));
}
/** How long an account's number is, by its country (the IBAN registry). */
const IBAN = new Map('AD24 AE23 AL28 AT20 AZ28 BA20 BE16 BG22 BH22 BR29 BY28 CH21 CR22 CY28 CZ24 DE22 DK18 DO28 EE20 EG29 ES24 FI18 FO18 FR27 GB22 GE22 GI23 GL18 GR27 GT28 HR21 HU28 IE22 IL23 IQ23 IS26 IT27 JO30 KW30 KZ20 LB28 LC32 LI21 LT20 LU20 LV21 MC27 MD24 ME22 MK19 MR27 MT31 MU30 NL18 NO15 PK24 PL28 PS29 PT25 QA29 RO24 RS22 SA24 SC31 SE24 SI19 SK24 SM27 ST25 SV28 TN24 TR26 UA29 VA22 VG24 XK20'.split(' ').map((x) => [x.slice(0, 2), Number(x.slice(2))]));
/** The first digits and the length of the cards people pay with. */
const CARD = /^(?:4\d{15}|5[0-8]\d{14}|2[2-7]\d{14}|3[47]\d{13}|35\d{14}|6\d{15}|62\d{15,17}|8[12]\d{14})$/;
/** A bank account's number that is called one: "account 55779911", "sort code 20-00-00". A day is none. */
const ACCOUNT_NUMBER = /\b(?:(?:bank )?(?:account|acct)(?: (?:no|number|nr))?|sort code|routing(?: (?:no|number))?|bsb|clabe|ifsc)\b\.?\s*(?:is|:|#)?\s*(?!\d{4}-\d{2}-\d{2}\b)\d(?:[ -]?\d){5,}\b/i;
/** A payment card's number or an IBAN in a text, by their own form and check digits, or an account's number that is called one: the owner types those into the bank's or the store's page only. */
function holdsMoneyNumber(text) {
  const t = text.replace(/\bhttps?:\/\/\S+/g, ' ');
  if (ACCOUNT_NUMBER.test(t)) return true;
  const card = (s) => CARD.test(s) && [...s].reverse().reduce((a, c, i) => a + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][c] : Number(c)), 0) % 10 === 0;
  const iban = (s) => [...(s.slice(4) + s.slice(0, 4))].map((c) => parseInt(c, 36)).join('').match(/\d{1,7}/g).reduce((a, c) => Number(`${a}${c}`) % 97, 0) === 1;
  if ((t.match(/(?<![\d-])(?:\d{4}([ ./-]?)\d{4}\1\d{4}\1\d{1,7}|\d{4}([ ./-]?)\d{6}\2\d{5})(?![\d-])/g) || []).some((s) => card(s.replace(/\D/g, '')))) return true;
  for (const m of t.matchAll(/(?<![A-Za-z0-9])([A-Za-z]{2})[ .-]?\d{2}(?=[ .-]?[A-Za-z0-9])/g)) {
    const most = IBAN.get(m[1].toUpperCase());
    const s = most && new RegExp(`^(?:[A-Za-z0-9][ .-]?){${most - 1}}[A-Za-z0-9](?![A-Za-z0-9])`).exec(t.slice(m.index))?.[0];
    if (s && iban(s.replace(/[ .-]/g, '').toUpperCase())) return true;
  }
  return false;
}
/** Why a text can't go into the plan or a card, '' when it can: a key, a card's or a bank's number, or a mail address in it (a room keeps every message). */
export function badText(s) {
  const t = flat(String(s ?? '').normalize('NFKC').replace(/[\u00ad\u200b-\u200f\u2060-\u2064\ufeff]/g, ''));
  if (holdsSecret(t)) return 'holds something that looks like a key or a password: it never goes into the plan, a card or a room. Take it out, or say it in other words when it is none';
  if (holdsMoneyNumber(t)) return 'holds the number of a payment card or a bank account: the owner types it into the bank\'s or the store\'s own page, never here. Take it out';
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(t)) return 'holds a mail address: leave it out, the room keeps every message';
  return '';
}
/** A password, or a PIN: "pin the page to the wall" and "a pin on the map" are none. */
const NAMES_SECRET = [new RegExp(`${PASSWORD}|${PIN_SMALL}|(?<!\\p{L})pin[ -]?codes?(?!\\p{L})`, 'iu'), new RegExp(PIN, 'u')];
/** Words of somebody's private life. A net as well: what an assistant says of its own user belongs to that user. */
const PRIVATE = /\b(?:divorc\w*|widow\w*|wife|husband|(?:boy|girl)friend|pregnan\w*|miscarriage|ill(?:ness)?|sick(?:ness)?|hospital\w*|surgery|cancer|diagnos\w*|depress\w*|burn(?:ed|t)?[ -]?out|therap(?:y|ist)|rehab|funeral|died|dying|mourning|(?<!technical )debts?|bankrupt\w*|(?:am|is|are|was) broke|overdraft|insolven\w*|evict\w*|unemployed|jobless|laid off|(?:got|was|been) fired|arrested|prison|jail|lawsuit|asylum)\b/i;
/** Why an answer can't be written down as it is said: as above, and stricter. The owner has just spoken: a password is never nearer, nor, in a reason (`life`), what is only theirs. What was seen, or the other way, may speak of a hospital's own host. */
export const badAnswer = (s, { life = true } = {}) => badText(s) || (NAMES_SECRET.some((re) => re.test(s)) ? 'names a password or a PIN: say what you saw or what they want without that word, and never the password itself' : '')
  || (life && PRIVATE.test(s) ? `speaks of somebody's private life ("${PRIVATE.exec(s)[0]}"), and everyone in the room reads it: leave that out, and say only what the project has to know ("not now", "too expensive")` : '');
/** Every text of a line that is written down, by the name the picks give it. */
const textsOf = (l) => [['"id"', (l.needs || []).join(' ')], ...['title', 'act', 'why', 'by', 'wait', 'cost', 'stop', 'yes', 'without', 'recommend', 'key', 'done'].map((k) => [`"${k}"`, l[k]]), ['"none"', l.none?.way], ['"guess"', [].concat(l.guess || []).join(', ')],
  ...(l.steps || []).flatMap((s, i) => [[`step ${i + 1}`, s.do], [`step ${i + 1}'s hint`, s.hint], [`step ${i + 1}'s page`, s.open]]), ...(l.read || []).flatMap(([, pages]) => pages).map((p) => ['"pages"', p])];
const SHOWN_ID = /\bD\s?\d{1,4}\b|\b[A-Z]\d{1,2}\b|\bwalls?\s*#?\d+\b|\b[a-z]{1,3}\d{1,3}\b/;
/** What a line's job says under "held:": what to do, its minutes, the recommendation, the day it was asked, and whose it is. */
const heldWords = (l, today = '', owner = '') => `${flat(l.act).replace(/\.$/, '')}, about ${many(l.minutes, 'minute')}. Recommended: ${flat(l.recommend).replace(/\.$/, '')}.${today ? ` (added ${today})` : ''}${owner ? ` (who: ${owner})` : ''}`;
const nothing = (s) => /^(none|free|nothing to pay)$/i.test(flat(s) || 'none');
const PLACE = /^(?:In|On|At|From|Inside|Through|Using|Via|By|With|For)\s[^:]{1,40}:\s+\S/;
/** What the room's card would refuse in a line → problems (the engine's cardProblems and secretRisks, in short). */
export function lineProblems(l) {
  const out = [];
  for (const [k, v] of textsOf(l)) if ((v && typeof v === 'object') || /\[object \w+\]/.test(v)) out.push(`its ${k} is no text`);
  const t = (s) => String(s || '').replace(/\bhttps?:\/\/\S+/g, ' ').replace(/[\w-]+\.[a-z][\w.-]*/gi, ' ');
  if (!l.title) out.push('has no title');
  if ([...l.title].length > 64) out.push(`its title is ${[...l.title].length} characters, at most 64`);
  if (SHOWN_ID.test(t(l.title))) out.push(`its title shows an id ("${SHOWN_ID.exec(t(l.title))[0]}"): say it in words`);
  if (!l.act) out.push('has no act: one thing for the owner to do, starting with a verb');
  if ([...l.act].length > 140) out.push(`its act is ${[...l.act].length} characters, at most 140`);
  if (l.minutes > 0 && minutesOf(heldWords(l)) !== l.minutes) out.push('its act names a time of its own ("5 minutes"), which the page and the owner\'s list would read as the line\'s: say it another way, or in a step');
  else if (l.minutes > 0 && (heldAct(heldWords(l)) !== flat(l.act).replace(/[.\s]+$/, '') || (l.recommend && recommended(heldWords(l)) !== stop(l.recommend).slice(0, -1)))) out.push('its act holds words that end it for the owner\'s list ("about an hour", "we recommend", a bracket that begins with "who:"): say it another way');
  if (/\d/.test(flat(l.cost)) && nothing(l.stop)) out.push('names a price and does not say what ends it ("stop"; "paid once" when nothing goes on)');
  if (!l.recommend) out.push('has no recommendation');
  if (/[.!?]\s+\S/.test(l.recommend)) out.push('its recommendation is more than one sentence');
  if (!(l.minutes > 0)) out.push('has no minutes of the owner\'s time');
  if (!l.wall.length || l.wall.some((w) => !WALLS.includes(w))) out.push(`its wall is none of ${WALLS.join(', ')}`);
  if (!Object.hasOwn(ASK, String(l.ask))) out.push(typeof l.ask === 'string' ? `"${l.ask}" is not today, week or live` : 'does not say when it is asked ("ask": "today", "week" or "live")');
  if (!['all', 'part', 'nothing'].includes(l.none.covers) || !l.none.way) out.push('does not say the other way when the owner has not got it (none: { covers: all, part or nothing, way })');
  const room = roomOf(l.needs?.length);
  if (l.title && l.act && l.recommend && lineWords(l) > room) out.push(`is ${lineWords(l)} words on the page, at most ${room}: say it shorter, and let the steps' hints hold the rest`);
  if (!l.without) out.push('does not say what the build does meanwhile (without)');
  if (!l.steps.length) out.push('has no step');
  l.steps.forEach((s, i) => {
    const text = flat(s.do);
    if (!s.open && !PLACE.test(text)) out.push(`step ${i + 1} has no page and no place: add "open", or start it with where it happens ("In this chat: ...")`);
    if (s.open && !/^https?:\/\/[^\s"'<>]+$/.test(s.open)) out.push(`step ${i + 1}'s page is no web address`);
    if ([...text].length > 100) out.push(`step ${i + 1} is ${[...text].length} characters, at most 100: move the rest to its hint`);
    if (/[.!?;]\s+\S/.test(text.replace(/"[^"]*"/g, '""'))) out.push(`step ${i + 1} says more than one thing: move the rest to its hint`);
    if (pastesKey(s)) out.push(`step ${i + 1} pastes a key: say where it goes and "never into AIsle"`);
  });
  for (const p of (l.read || []).flatMap(([, pages]) => pages)) if (!/^https?:\/\/[^\s"'<>]+$|\[object/.test(p)) out.push(`its "pages" holds "${flat(p)}", which is no web address`);
  for (const [k, v] of textsOf(l)) { const bad = badText(v); if (bad) out.push(`its ${k} ${bad}`); }
  return out;
}

// ---------------------------------------------------------------- list and fill

/** The needs of the checked list that belong to any of `kinds`. */
export const needsOf = (data, kinds) => data.needs.filter((n) => n.kinds.some((k) => kinds.includes(k)));
const askOf = (need, kinds) => { const set = kinds.map((k) => need.askFor?.[k]).filter(Boolean); return set.length ? set.sort((a, b) => Object.keys(ASK).indexOf(a) - Object.keys(ASK).indexOf(b))[0] : need.ask; };

const EU = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE'.split(' ');
/** The European Economic Area: some of the Union's laws hold there too. */
const EEA = [...EU, 'IS', 'LI', 'NO'];
/** The countries that pay with the euro. */
const EURO = 'AT BE BG HR CY DE EE ES FI FR GR IE IT LT LU LV MT NL PT SI SK'.split(' ');
const GROUPS = { EU, EEA, EURO };
/** Does a fact hold where the owner lives? One with no `in` holds everywhere, and with no country said each is kept. */
const holdsIn = (fact, country) => !fact.in || !country || [].concat(fact.in).some((x) => x === country || GROUPS[x]?.includes(country));
/** The facts of which one must hold where the owner lives, or a need's price, wait or law is another country's: those it names as `local`, else all of them when each holds in some countries only. */
const localOf = (need, data) => (need.local ?? (need.facts.every((x) => data.facts[x].in) ? need.facts : [])).map((x) => data.facts[x]);
/** The fact that shuts a need's maker to a firm of this country (its own list has not got it), and what a pick must then say of another maker → { fact, fields } or null. */
function shutIn(need, data, country) {
  const fact = country && need.facts.map((x) => data.facts[x]).find((x) => x.only && !x.only.split(' ').includes(country));
  if (!fact) return null;
  const names = (s) => low(s).includes(low(fact.maker));
  return { fact, fields: ['act', 'cost', 'wait', ...['why', 'by', 'yes', 'without', 'recommend', 'key', 'done'].filter((k) => names(need[k] ?? '')), ...(names(JSON.stringify(need.steps)) ? ['steps'] : []), 'pages'] };
}
const COUNTRY_NAMED = /\b(?:UK|US|EU|Britain|France|Germany|Poland)\b/;
/** What a pick must say in the list's place, since the list's own words are from elsewhere → names of fields. */
function foreignIn(need, data, country) {
  // Where the list's words hold, a step for another country of the same kind (Poland's register beside Germany's) says which it is for.
  const local = localOf(need, data), here = local.some((x) => holdsIn(x, country));
  const away = need.facts.map((x) => data.facts[x]).filter((x) => !holdsIn(x, country) && !(here && need.local && local.includes(x))).map((x) => x.page);
  const steps = need.steps.some((s) => away.includes(s.open)) ? ['steps'] : [];
  if (!local.length || here) return steps;
  const named = ['why', 'yes', 'stop', 'by', 'without', 'recommend'].filter((k) => COUNTRY_NAMED.test(need[k]) || (k === 'why' && /\d/.test(need.why)));
  return [...new Set([...(nothing(need.cost) ? ['why'] : ['cost', 'wait']), ...named, ...steps, 'pages'])];
}
/** Does a step have a key pasted, and not say that it goes nowhere near a room? */
const pastesKey = (s) => { const both = `${flat(s.do)} ${s.hint || ''}`.toLowerCase(); return /\b(key|token|secret|password|credential)s?\b/.test(both) && /\bpaste\b/.test(both) && !/never into aisle/.test(both); };
/** A number that somebody must have read somewhere: a sum of money, a time to wait. */
/** A sum of money as people write it: "$90", "90 GBP", "GBP 90", "90-euro", "90 kr", "5 million dollars"; and a share of one, "1.5%". */
const CODES = 'EUR|USD|GBP|CHF|PLN|SEK|NOK|DKK|CZK|HUF|RON|CAD|AUD|NZD|ILS|INR|JPY|BRL|ZAR|MXN|SGD|HKD', SIGNS = '[$€£¥₪₹₺₴₩]';
const SUMS = [new RegExp(`${SIGNS}\\s?\\d|\\d[\\d.,]*[\\s-]?(?:(?:k|m|thousand|million|billion)[\\s-]?)?(?:${SIGNS}|%|(?:${CODES}|(?:(?:US|British|Swiss|Canadian|Australian|New Zealand|Czech|Swedish|Danish|Norwegian|Indian) )?(?:euros?|dollars?|pounds?|cents?|pence|quid|kr|kč|zł|lei|rupees?|francs?|crowns?|shekels?|yen|pesos?|rands?))(?!\\p{L}))`, 'iu'), new RegExp(`(?<!\\p{L})(?:${CODES}|TRY|Rs\\.?|[Kk]r\\.?)\\s?\\d(?![\\d.,]*\\s?times?\\b)|\\d\\s?TRY(?!\\p{L})`, 'u')];
const hasSum = (s) => SUMS.some((re) => re.test(s));
const SPAN = /\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?:business |working )?(?:minutes?|hours?|days?|weeks?|months?)\b/i;
/** Nothing to pay, and why: "none, you own it already". A bare "none" where the list has a price says too little. */
const NOTHING_SINCE = /^(?:none|nothing|free)\s*[,:;(]\s*(?!.*\d)\S.{3,}/i;
const GUESSED = /\b(?:a|my) guess\b|\bnot known\b/i, TO_ASK = /\bask (?:for|them|the|it)\b/i;
/** Does a text say itself that its price or its wait is no fact: "(a guess)", "not known yet"; "ask them" where it names neither. */
const isGuess = (s) => GUESSED.test(s) || (TO_ASK.test(s) && !hasSum(s) && !SPAN.test(s));
/** Prices, waits and sums of money in a pick's own words (`own`) that no page stands behind and that don't say they are a guess → problems, each text by itself. A cost or a wait that is not the list's own has left the list's page behind too. */
const unread = (own, listed = null) => {
  if (own('pages')) return [];
  const steps = (x) => stepsOf(x).flatMap((s, i) => [[`step ${i + 1}`, s.do], [`step ${i + 1}'s hint`, s.hint]]), listedSteps = steps(listed?.steps).map(([, s]) => flat(s)).join('\n');
  return [...['cost', 'wait', 'title', 'act', 'why', 'by', 'stop', 'yes', 'without', 'recommend', 'key', 'done'].map((k) => [`"${k}"`, waitWords(own(k)), flat(waitWords(listed?.[k])), k]), ['"none"', own('none')?.way, flat(listed?.none?.way)], ...steps(own('steps')).map((s) => [...s, listedSteps])].flatMap(([where, raw, theirs, k]) => {
    const v = raw && typeof raw === 'object' ? '' : flat(raw);
    if (!v || isGuess(v) || theirs.includes(v)) return [];
    const needsPage = k === 'cost' ? !NOTHING_SINCE.test(v) && (Boolean(listed) || !nothing(v)) : (k === 'wait' && (Boolean(listed) || SPAN.test(v))) || hasSum(v);
    return needsPage ? [`its ${where} says "${v}", and no page stands behind it: name the page you read it on in "pages", or write "(a guess)" beside it${k === 'cost' || k === 'wait' ? '' : ', or leave the sum out'}`] : [];
  });
};
/** Is this a person's name for the room and for the owner's list? Their own two rules (engine/aisle/plan.mjs isPerson and personNamed): the lines of anybody else are on nobody's list. */
const NOBODY = /^[\s[(]*(?:none|nobody|no one|n\/a|n\.?a\.?|tbd|tba|to be (?:decided|determined|announced|confirmed)|unknown|never|nothing|-+|—|–|…|\.{3}|\?+)(?:[\s.,;:!?…)\]—–-]*\b(?:yet|later)\b)*[\s.,;:!?…)\]—–-]*$/i;
const MODEL = '(?:claude|codex|gemini|gpt[\\w.-]*|chatgpt|copilot|cursor|opus|sonnet|haiku|fable|astra)(?:\\s+(?:code|cli|-p|pro|ultra|flash|max|mini|desktop|app|opus|sonnet|haiku|\\d[\\w.]*))*';
const ROLE = '(?:ai(?:\\s+(?:chat|agent|session|worker))?|(?:agents?|bots?)(?:\\s+[\\p{L}\\d-]+)?|subagents?|robots?|brains?\\d*|workers?|helpers?|assistants?|chats?|sessions?|runners?|schedulers?|keepers?|overseers?|listeners?|models?|cron|ci|jobs?|scripts?|hooks?|pcs?(?:\\s*\\d+|\\s+[\\p{L}\\d]{1,2})?|laptops?|machines?|servers?|aisle(?:\\s+chat)?|nobody|no one|someone|somebody|anyone|anybody)';
const PROGRAM = new RegExp(`^(?:${MODEL}|(?:[\\p{L}\\d.'’-]+\\s+)+(?:claude|codex|copilot|cursor|chatgpt|assistants?)|(?:(?:the|an|a|my|your|our|his|her|their|its|this|that|these|those|each|any|every|some|both|all|one|two|three|four|five|\\d+)\\s+)?(?:(?:[\\p{L}\\d-]+\\s+){0,3}[\\p{L}\\d-]+['’]s\\s+)?(?:(?:main|new|old|other|second|first|own|aisle|keeper|hub|brain|review|worker|cron|ci|ai|pc\\s*\\d+|${MODEL})\\s+){0,2}(?:${ROLE}|${MODEL}))$`, 'iu');
export function isPersonName(name) {
  const s = flat(name).replace(/([-?])\1{3,}/g, '$1$1$1');
  if (!s || /^(none|nobody|-|n\/a|tbd)$/i.test(s) || /^(ai|agent|bot)\b/i.test(s) || /\((ai|agent|bot)\b/i.test(s) || /\b(claude|gpt|codex|gemini|astra|copilot)\b/i.test(s) || NOBODY.test(s)) return false;
  const one = (x) => { const p = x.trim().replace(/\s*\([^()]*\)\s*$/, '').replace(/\s+on\s+.*$/i, '').trim(); return !/\((?:ai|agent|bot)\)/i.test(x) && Boolean(p) && !NOBODY.test(p) && !PROGRAM.test(p); };
  return s.split(/\s*(?:,|&|\+|;|\band\b)\s*/i).some((part) => { const all = part.split(/\s*(?:\bor\b|\/)\s*/i).filter(Boolean); return all.length > 0 && all.every(one); });
}
const NO_PERSON = 'write another name of theirs, such as the family name alone';
/** Two letters people write for a country whose code is another one, and those that are no country's. */
const COUNTRY = { UK: 'GB', EL: 'GR' }, NO_COUNTRY = ['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ'];
const REGIONS = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
/** A country's name by its two letters, '' when they are none's (a Node that knows no names takes any two letters). */
export const countryName = (c) => (!/^[A-Z]{2}$/.test(c) || NO_COUNTRY.includes(c) ? '' : !REGIONS.of('GB') ? c : (REGIONS.of(c) || '').replace(/^(?=United |Netherlands|Philippines|Bahamas|Gambia|Maldives|Seychelles|Dominican Rep|.* Islands$)/, 'the '));
/** The plan says for which country its owner's prices and rules were read. A hand that changes the line may write it as in the picks: "gb", "UK". */
const COUNTRY_LINE = /^Country, for prices and rules:\s*(.*?)[\s.]*$/i, twoLetters = (c) => COUNTRY[c.toUpperCase()] || c.toUpperCase();
const countryLine = (plan) => plan.lines.map((l) => COUNTRY_LINE.exec(l.trim())?.[1]).find((c) => c !== undefined);
export const countryOf = (plan) => { const c = twoLetters(countryLine(plan) || ''); return countryName(c) ? c : ''; };

export function listText(data, kinds, { today, self = 'needs.mjs' }) {
  const needs = needsOf(data, kinds);
  const out = [`The checked list for ${kinds.map((k) => `${k} (${data.kinds[k]})`).join(' and ')}: ${many(needs.length, 'thing')} an owner may have to give. Decide each one: a line of the page, part of another line, or not asked and why.`, ''];
  for (const n of needs) {
    const pages = n.facts.map((f) => data.facts[f]);
    const old = pages.some((p) => daysFrom(p.read, today) > STALE_DAYS);
    out.push(`${n.id}: ${n.title}`, `  asked when ${n.applies}; not when ${n.not}`,
      `  ${askOf(n, kinds)}, ${n.minutes} min; wait: ${n.wait.words}; cost: ${n.cost}${n.none.covers === 'nothing' ? '; no way round it' : `; or: ${n.none.way}`}`);
    const local = localOf(n, data);
    if (local.length) out.push(`  its price, wait or law is that of ${[...new Set(local.flatMap((p) => p.in || []))].join(', ')}: anywhere else read that country's own page and name it in "pages"`);
    if (n.own) out.push(`  an example only: say its ${n.own.join(', ')} yourself, from the page that fits this project`);
    if (old) out.push(`  READ AGAIN first (read more than ${STALE_DAYS} days ago): ${pages.map((p) => p.page).join(' ')}`);
  }
  out.push('', 'Then write the picks to a file outside aisle/ and run', `  node "${self}" fill --dir "<the project's folder>" --picks "<that file>" --dry`, JSON.stringify({
    owner: '<the owner\'s first name>', country: '<where they live, two letters: only that country\'s pages go on the cards>', kinds, large: '<only when it needs more than ' + MOST + ' lines: why it is not small>', goal: '<the goal these lines serve, G1 or another; leave it out for the whole>',
    yes: [{ need: needs[0].id, title: '<say it for this project; leave a field out to keep the list\'s words>', wait: '<words: how long it then takes>', days: 0, with: ['<another need the same visit gives>'], pages: ['<the page you read, when you changed the cost or the wait>'] }],
    no: { [needs.at(-1).id]: `<why not, at most ${NO_MOST} characters>` },
    own: [{ title: '<what only this owner knows or has, at most 64 characters>', act: '<one thing to do, starting with a verb>', why: '...', by: '<the job it is needed for>', ask: 'today | week | live', minutes: 10, wait: '<how long it then takes>', days: 0, cost: 'none', stop: '<what stops the cost>', pages: ['<the page it stands on>'], wall: ['hands'], yes: 'nobody', without: '<what you do meanwhile>', none: { covers: 'all | part | nothing', way: '<the other way>' }, recommend: '<one sentence>', steps: [{ do: '<one action>', open: 'https://...', hint: '...' }], done: '<what you can see the moment they have done it, not what you build with it>' }],
  }, null, 1));
  return out.join('\n');
}

/** A field of the picks as words, '' when it is none, or when the template's own "<...>" words still fill it. */
const given = (s) => ((s && typeof s === 'object') || /^<.*>$/.test(flat(s)) ? '' : flat(s));
/** What a pick gives itself: `own('cost')`, undefined for a field left out, left empty or left with the template's own words. */
const ownOf = (y) => (k) => { const v = Array.isArray(y[k]) ? y[k].filter((x) => typeof x === 'object' || given(x)) : y[k]; return v === null || (Array.isArray(v) && !v.length) || (typeof v === 'string' && !given(v)) ? undefined : v; };
/** What of a line is a guess: as the pick says it, or as usual, and a price or a wait whose own words say so. */
const guessOf = (own, usual) => [...new Set([...[].concat(own('guess') ?? usual).map(flat), ...['cost', 'wait'].filter((k) => isGuess(flat(waitWords(own(k)))))])];
/** The pages behind a line, each with the day it was read: the pick's own, and the list's while its price or its wait is still the list's. */
function readOn(groups) {
  const days = new Map();
  for (const [day, pages] of groups) if (pages.length) days.set(day, [...(days.get(day) || []), ...pages]);
  return [...days].sort((a, b) => (a[0] < b[0] ? -1 : 1));
}
/** A pick's wait: words, or as the list itself writes it, { days: [from, to], words }. */
const waitWords = (w) => (w && typeof w === 'object' ? w.words : w);
/** Whole minutes: a part of one counts as one, as the owner's list reads whole ones only. */
const wholeMinutes = (m) => Math.ceil(Number(m)) || 0;
/** Steps as the picks may write them: one or several, each its words or { do, open, hint }. */
const stepsOf = (steps) => [].concat(steps || []).filter(Boolean).map((s) => (typeof s === 'object' ? s : { do: String(s) }));
const waitDays = (w) => (Array.isArray(w?.days) ? w.days.at(-1) : undefined);
/** A file's words however Windows saved it: UTF-8, or UTF-16 with its mark, as ">" of Windows PowerShell 5.1 does. */
const wordsIn = (file) => { const b = readFileSync(file), mark = b.subarray(0, 2).toString('hex'); return (mark === 'fffe' ? b.toString('utf16le') : mark === 'feff' ? b.swap16().toString('utf16le') : b.toString('utf8')).replace(/^\ufeff/, ''); };
/** The picks against the list → { lines, no, problems }: every listed need is said once, each line whole. */
export function readPicks(picks, data, { today, said = new Map(), onPage = new Map(), at = new Map(), home = '' } = {}) {
  const problems = [];
  // A line that is there and open is changed where it stands: its number, its waits and the jobs after it stay.
  const byHand = (id) => (said.get(id) === 'on the page' && at.has(id) ? `. To change that line, edit its row in aisle/PLAN.md and its card aisle/missions/${at.get(id)}.md, then run "check"` : '');
  const kinds = [].concat(picks?.kinds || []);
  for (const k of kinds) if (!data.kinds[k]) problems.push(`"${k}" is no kind of the list: ${Object.keys(data.kinds).join(', ')}`);
  if (!kinds.length) problems.push(`name at least one kind: ${Object.keys(data.kinds).join(', ')}`);
  const owner = given(picks?.owner);
  if (!owner) problems.push('say the owner\'s name in "owner"');
  else if (badText(owner)) problems.push(`the owner's name ${badText(owner)}`);
  else if (/[()|]/.test(owner)) problems.push(`the owner's name "${owner}" holds a bracket or a bar: say the name alone, the room finds their lines by it`);
  else if (!isPersonName(owner)) problems.push(`the room reads "${owner}" as no person's name, so these lines would be on nobody's list: ${NO_PERSON}`);
  const picked = twoLetters(given(picks?.country)), country = picked || home;
  if (picked && !countryName(picked)) problems.push(`the country "${given(picks.country)}" is no country's two letters, like GB or DE`);
  else if (picked && home && picked !== home) problems.push(`the plan was made for an owner in ${countryName(home)} ("Country, for prices and rules: ${home}."), and the picks say ${picked}: if ${picked} is right, change that line of aisle/PLAN.md, and read the prices and rules of the lines that are there again`);
  const byId = new Map(data.needs.map((n) => [n.id, n]));
  const no = {};
  const once = new Set();
  const take = (id, where) => {
    if (!byId.has(id)) { problems.push(id && typeof id !== 'object' ? `"${id}" (${where}) is not on the list; what only this project needs goes under "own"` : `one under "${where}" names no need: write its word from the list, such as "need": "home"`); return null; }
    if (once.has(id)) problems.push(`"${id}" is said twice`);
    once.add(id);
    if (said.has(id) && where !== 'no') problems.push(`"${id}" was asked already (${said.get(id)}): nothing is asked twice${/^none\b/.test(said.get(id)) ? '. Has the owner got it after all, answer its line with "done"' : byHand(id)}`);
    return byId.get(id);
  };
  const lines = [];
  for (const pick of [].concat(picks?.yes || [])) {
    const own = ownOf(pick && typeof pick === 'object' ? pick : { need: pick });
    const all = [own('need'), ...[].concat(own('with') || [])].map((id) => take(id, 'yes')).filter(Boolean);
    if (!all.length) continue;
    const [n, ...rest] = all;
    if (rest.length && !(own('title') && own('act'))) problems.push(`"${all.map((x) => x.id).join(' with ')}" is one line for ${all.length} needs: say its "title" and its "act" for all of them`);
    const join2 = (k) => [n, ...rest].map((x) => x[k]).filter((v, i, a) => v && !/^(none|nobody|free|nothing to pay)$/i.test(v) && a.indexOf(v) === i).join('; ') || n[k];
    const worst = [n, ...rest].reduce((a, b) => ((b.wait.days?.[1] ?? 99) > (a.wait.days?.[1] ?? 99) ? b : a));
    const facts = [...new Set(all.filter((x) => !shutIn(x, data, country)).flatMap((x) => x.facts))].map((f) => data.facts[f]).filter((f) => holdsIn(f, country));
    for (const x of all) {
      if (!country && localOf(x, data).length) { problems.push(`"${x.id}": its price, its wait or its law is another one in each country: say the owner's "country", two letters`); continue; }
      const shut = shutIn(x, data, country), asks = shut?.fields || foreignIn(x, data, country);
      // Where each price, wait and reason that is asked for says itself that it is a guess, no page was read, so none is asked for.
      const told = [...asks, ...(x.own || [])].filter((k) => ['cost', 'wait', 'why'].includes(k));
      const guessed = told.length > 0 && told.every((k) => isGuess(flat(waitWords(own(k))))), missing = (k) => own(k) === undefined && !(k === 'pages' && guessed);
      const left = asks.filter(missing);
      if (left.length && shut) problems.push(`"${x.id}": ${shut.fact.maker} ${shut.fact.shut || 'opens no ordinary account'} for a firm from ${country} (its own list: ${shut.fact.page}): find one that does, and say its ${left.map((k) => `"${k}"`).join(', ')}`);
      else if (left.length) problems.push(`"${x.id}": what the list says is not from ${country}: read that country's own page, and say its ${left.map((k) => `"${k}"`).join(', ')}`);
      const example = (x.own || []).filter((k) => missing(k) && !left.includes(k));
      if (example.length) problems.push(`"${x.id}": what the list says is an example: read the page that fits this project, and say its ${example.map((k) => `"${k}"`).join(', ')}`);
    }
    for (const p of unread(own, { ...n, cost: join2('cost'), wait: worst.wait })) problems.push(`"${flat(own('title')) || n.title}" ${p}`);
    const pages = [].concat(own('pages') || []).map(flat), wait = waitWords(own('wait')), cost = own('cost');
    lines.push({
      needs: all.map((x) => x.id), title: own('title') ?? n.title, act: own('act') ?? n.act, why: own('why') ?? n.why, by: own('by') ?? n.by, ask: own('ask') ?? Object.keys(ASK).find((a) => all.some((x) => askOf(x, kinds) === a)),
      minutes: wholeMinutes(own('minutes') ?? all.reduce((a, x) => a + x.minutes, 0)), wait: wait ?? worst.wait.words, days: Number(own('days') ?? waitDays(own('wait')) ?? (worst.wait.days ? worst.wait.days[1] : 30)) || 0,
      cost: cost ?? join2('cost'), stop: own('stop') ?? join2('stop'), wall: own('wall') ? [].concat(own('wall')) : WALLS.filter((w) => all.some((x) => x.wall.includes(w))), yes: own('yes') ?? join2('yes'),
      without: own('without') ?? n.without, none: own('none') ?? n.none, recommend: own('recommend') ?? n.recommend, key: own('key') ?? all.map((x) => x.key).filter(Boolean).join('; '),
      steps: own('steps') ? stepsOf(own('steps')) : all.flatMap((x) => x.steps), done: own('done') ?? all.map((x) => x.done).join('; and '),
      read: readOn([[today, pages], [facts.map((f) => f.read).sort()[0], pages.length && wait && cost ? [] : [...new Set(facts.map((f) => f.page))].filter((p) => !pages.includes(p))]]),
      guess: guessOf(own, all.flatMap((x) => x.guess).filter((k) => k === 'minutes' || own(k) === undefined || !pages.length)),
    });
  }
  for (const [i, line] of [].concat(picks?.own || []).entries()) {
    const own = ownOf(line && typeof line === 'object' ? line : { title: line }), text = (k) => (typeof own(k) === 'object' ? own(k) : flat(own(k)));
    const id = `own ${flat(own('id') || own('title')).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-|-$/g, '')}`;
    if (once.has(id)) problems.push(`the own line "${flat(own('title'))}" is said twice`);
    if (said.has(id)) problems.push(`the own line "${flat(own('title'))}" was asked already (${said.get(id)}): nothing is asked twice${byHand(id)}`);
    once.add(id);
    lines.push({
      needs: [id], title: text('title'), act: text('act'), why: text('why'), by: text('by'), ask: own('ask'), minutes: wholeMinutes(own('minutes')),
      wait: waitWords(text('wait')) || 'none', days: Number(own('days') ?? waitDays(own('wait')) ?? 0) || 0, cost: text('cost') || 'none', stop: text('stop') || (nothing(text('cost')) ? 'nothing to pay' : ''), wall: [].concat(own('wall') || []), yes: text('yes') || 'nobody', without: text('without'),
      none: own('none') || {}, recommend: typeof text('recommend') === 'string' ? text('recommend').replace(/\.$/, '') : text('recommend'), key: text('key'), steps: stepsOf(own('steps')), done: text('done') || text('title'), read: readOn([[today, [].concat(own('pages') || []).map(flat)]]), guess: guessOf(own, ['minutes', 'wait']),
    });
    if (!own('title')) problems.push(`own line ${i + 1} has no title`);
    for (const p of unread(own)) problems.push(`"${flat(own('title'))}" ${p}`);
  }
  for (const [id, why] of Object.entries(picks?.no || {})) {
    if (!take(id, 'no')) continue;
    if (onPage.has(id)) problems.push(`"${id}" is a line of the page already (${onPage.get(id)}): answer that line, in place of a "no" here`);
    if (given(why).length < 3) problems.push(`"${id}" is not asked: say why in a few words`);
    if ([...flat(why)].length > NO_MOST) problems.push(`"${id}" is not asked: its reason is ${[...flat(why)].length} characters, at most ${NO_MOST}`);
    no[id] = flat(why).replace(/;/g, ',').replace(/\.$/, '');
    if (badAnswer(why)) problems.push(`"${id}" ${badAnswer(why)}`);
  }
  const unsaid = kinds.every((k) => data.kinds[k]) ? needsOf(data, kinds).filter((n) => !once.has(n.id) && !said.has(n.id)) : [];
  if (unsaid.length) problems.push(`not decided yet: ${unsaid.map((n) => `${n.id} (${n.title})`).join('; ')}: put each under "yes", in a line's "with", or under "no" with why`);
  for (const l of lines) for (const k of ['title', 'act', 'recommend', 'done']) l[k] = inLine(l[k]);
  const called = (l) => (l.title && !/\[object \w+\]/.test(l.title) ? `"${l.title}"` : /^own /.test(l.needs[0]) ? 'a line of "own"' : `"${l.needs[0]}"`);
  for (const l of lines) for (const p of lineProblems(l)) problems.push(`${called(l)} ${p}`);
  const large = given(picks?.large);
  const most = large ? MOST_LARGE : MOST;
  if (lines.length > most) problems.push(`${many(lines.length, 'line')}, at most ${most}${large ? '' : ` for a small project`}: put needs one visit gives into one line ("with")${large ? '' : ', or say in "large" why this project is not small'}`);
  // Today first, then this week, then going live; inside each the longest wait first.
  const order = Object.keys(ASK);
  lines.sort((a, b) => order.indexOf(a.ask) - order.indexOf(b.ask) || b.days - a.days);
  return { lines, no, problems, owner, country };
}

const NOT_ASKED = /^Not asked, and why: (.*)$/;
/** The needs a plan already answers for: id → words, from its cards ("Need:") and its "Not asked" line. */
export function saidNeeds(plan, cards) {
  const said = new Map();
  for (const c of cards.values()) for (const id of (c.fields.need || '').split(',').map((s) => s.trim()).filter(Boolean)) said.set(id, c.fields.answer || 'on the page');
  return said;
}
const notAsked = (plan) => new Map(plan.lines.map((l) => NOT_ASKED.exec(l.trim())?.[1]).filter(Boolean).flatMap((t) => t.replace(/\.$/, '').split('; ')).map((x) => [x.split(':')[0].trim(), x.slice(x.indexOf(':') + 1).trim()]));

/** The nodes that stand in the same block as the Owner line: a note below that block may begin with "Domain:" as well. */
function ownBlock(plan) {
  const mark = (l) => /^\s{0,3}(?:```|~~~)/.test(l);
  const close = plan.owner && plan.lines.slice(0, plan.owner.i).filter(mark).length % 2 ? plan.lines.findIndex((l, i) => i > plan.owner.i && mark(l)) : -1;
  return plan.nodes.filter((n) => close < 0 || n.i < close);
}
export const domainName = (owner) => `What only ${owner} can give`;
/** The new lines written into PLAN.md's text → { text, ids, problems }. */
export function fillPlan(text, { owner, goal, lines, no, today, goalLine, who = '', used = [], country = '' }) {
  const plan = readPlan(text);
  const problems = [];
  const first = plan.nodes[0]?.i ?? plan.lines.length;
  const goals = plan.lines.map((l, i) => ({ i, m: /^\s*Goal\s+(G\d{1,2})\s*:/i.exec(l) })).filter((g) => g.m && g.i < first);
  if (!goals.length) return { text, ids: [], problems: ['the plan has no goal tree: write aisle/GOAL.md and the ```goals fence first (bring-project, step 3)'] };
  const want = String(goal || goals[0].m[1]).toUpperCase();
  const g = goals.find((x) => x.m[1].toUpperCase() === want);
  if (!g) return { text, ids: [], problems: [`the goal tree has no ${want}`] };
  if (!plan.owner && plan.nodes.length) return { text, ids: [], problems: ['the plan has parts but no Owner line above them, and one below would be a second one: write the line Owner: <their name> | goal: "<the goal>" above the first part'] };
  const name = domainName(owner);
  let max = 0;
  for (const id of [...plan.jobs.map((j) => j.id), ...used]) { const m = /^w(\d+)$/i.exec(id); if (m) max = Math.max(max, Number(m[1])); }
  const ids = lines.map((_, k) => `w${max + k + 1}`);
  const block = ownBlock(plan);
  const old = block.find((n) => n.kind === 'Domain' && n.parts[0] === name);
  const over = block.find((n) => n.kind === 'Overseer');
  const dom = block.find((n) => n.kind === 'Domain');
  const pad = ' '.repeat(old?.indent ?? (over ? dom?.indent ?? over.indent + 2 : 4));
  const jobs = lines.map((l, k) => `${pad}    Job ${ids[k]}: ${flat(l.title)} | owner ${owner} | agent none | status ${l.ask === 'live' ? 'not started' : 'blocked'} | type wall | hours: ${LOOK_HOURS} | held: ${heldWords(l, today, owner)} | wall: ${l.wall.join(', ')}${l.ask === 'live' ? ` | waits: date ${addDays(today, LIVE_DAYS)}` : ''} | Blocks: none | Done when: ${flat(l.done)}`);
  const head = [`${pad}Domain: ${name} | serves: ${want}`, `${pad}  Sub-domain: Asked before the first job`];
  // Each edit works on the array from its end upwards, so an earlier index stays right.
  const edits = [];
  if (old) {
    const inside = block.filter((n) => { for (let p = n; p; p = p.parent) if (p === old) return true; return false; });
    edits.push([endOf(plan, inside.at(-1)), 0, jobs]);
  } else if (plan.owner) edits.push([endOf(plan, block.at(-1)), 0, [...(over ? [] : ['  Overseer: AIsle chat (AI)']), ...head, ...jobs]]);
  else {
    while (plan.lines.length && !plan.lines.at(-1).trim()) plan.lines.pop();
    edits.push([plan.lines.length, 0, ['', '```text', `Owner: ${owner} | goal: "${goalLine}"${who ? ` | for: ${who}` : ''}`, '  Overseer: AIsle chat (AI)', ...head, ...jobs, '```', '']]);
  }
  const below = () => { const close = plan.lines.findIndex((l, i) => i > goals.at(-1).i && /^\s*```\s*$/.test(l) && i < (plan.nodes[0]?.i ?? Infinity)); return (close >= 0 ? close : goals.at(-1).i) + 1; };
  if (country && !countryOf(plan)) { const line = `Country, for prices and rules: ${country}.`, i = plan.lines.findIndex((l) => COUNTRY_LINE.test(l.trim())); edits.push(i < 0 ? [below(), 0, ['', line]] : [i, 1, [line]]); }
  const wasNo = plan.lines.findIndex((l) => NOT_ASKED.test(l.trim()));
  const allNo = new Map([...notAsked(plan), ...Object.entries(no)]);
  for (const id of lines.flatMap((l) => l.needs)) allNo.delete(id);   // asked now, so no longer "not asked"
  if (!allNo.size && wasNo >= 0) edits.push([wasNo, 1, []]);
  if (allNo.size) {
    const noLine = `Not asked, and why: ${[...allNo].map(([k, v]) => `${k}: ${v}`).join('; ')}.`;
    if (wasNo >= 0) edits.push([wasNo, 1, [noLine]]);
    else edits.push([below(), 0, ['', noLine]]);
  }
  if (!old) {
    const raw = plan.lines[g.i].trimEnd();
    edits.push([g.i, 1, [/\|\s*domains\s*:/i.test(raw) ? raw.replace(/(\|\s*domains\s*:\s*)([^|]*?)(\s*(?:\|.*)?)$/i, (m, a, b, c) => `${a}${b.trim() ? `${b.trim()}; ` : ''}${name}${c}`) : `${raw} | domains: ${name}`]]);
  }
  edits.sort((a, b) => b[0] - a[0]);
  for (const [at, del, add] of edits) plan.lines.splice(at, del, ...add);
  return { text: plan.lines.join(plan.eol), ids, problems };
}

// ---------------------------------------------------------------- the page

// What "held:" says, as the owner's list reads it (engine/aisle/true-list.mjs heldAct and readRecommendation, days.mjs readMinutes).
const noAdded = (s) => String(s ?? '').replace(/\s*\(added \d{4}-\d{2}-\d{2}\)/g, '');
const RECOMMEND = /\b(?:(?:I|We) recommend(?![a-z])\s*:?|Recommend(?:ed|ation)?\s*:)/i;
const heldAct = (h) => { const s = noAdded(h).replace(/\s*\((?:who: [^)]*|no money[^)]*|added [^)]*)\)/g, ''), end = s.search(RECOMMEND); return (end < 0 ? s : s.slice(0, end)).replace(/,?\s*(?:in )?about (?:\d+|an?|one|two|three|four|five|ten) (?:second|minute|hour)s?\b(?: in all| each)?/i, '').replace(/[.\s]+$/, '').trim(); };
const recommended = (h) => { const m = RECOMMEND.exec(h); return m ? /^\s*(.+?)(?:\.(?:\s|$)|$)/.exec(h.slice(m.index + m[0].length))?.[1].trim() || '' : ''; };
/** The minutes that words ask of a person, 0 when they name none. */
export function minutesOf(words) {
  const s = noAdded(words), at = (re) => re.exec(s);
  const one = at(/(?<![\d.,])\b(\d{1,3})\s*(?:minutes?|mins?)\b/i);
  const whole = (m) => m && !(one && one.index < m.index) && !/\b(?:every|each|per|in|within|after|before|last|next|past)\s+(?:(?:the|about)\s+)?$/i.test(s.slice(Math.max(0, m.index - 24), m.index));
  const both = at(/(?<![\d.,])\b(?:(\d{1,2})\s*(?:hours?|hrs?|h)\s*,?|(?:an?|one)\s+hour)\s*(?:and\s+)?(\d{1,2})\s*(?:minutes?|mins?|m)\b/i);
  if (whole(both)) return Number(both[1] ?? 1) * 60 + Number(both[2]);
  const half = at(/(?<![\d.,])\b(?:(\d{1,2})\s*(?:hours?|hrs?)|(?:an?|one)\s+hour)\s+and\s+a\s+half\b/i);
  if (whole(half)) return Number(half[1] ?? 1) * 60 + 30;
  const range = at(/(?<![\d.,])\b(\d{1,3})\s*(?:to|-|–)\s*(\d{1,3})\s*(?:minutes?|mins?)\b/i);
  if (range) return Number(range[2]);
  if (one) return Number(one[1]);
  if (/\b(?:a|one)\s+minute\b/i.test(s)) return 1;
  if (/\bhalf an hour\b/i.test(s)) return 30;
  const hours = at(/(?<![\d.,])\b(\d{1,2})\s*(?:hours?|hrs?)\b/i);
  return hours ? Number(hours[1]) * 60 : /\b(?:an|one)\s+hour\b/i.test(s) ? 60 : 0;
}
/** The page's lines, from the plan and the cards: every job of the owner's that only they can do. */
export function pageLines(plan, cards) {
  const out = [];
  for (const j of plan.jobs) {
    const held = field(j, 'held');
    const who = /\(who:\s*([^)]+)\)/i.exec(held)?.[1].trim() || '';
    if (!who || !/^wall$/i.test(field(j, 'type'))) continue;
    const c = cards.get(j.id) || null;
    const num = /^w(\d+)$/i.exec(j.id);
    out.push({
      id: j.id, n: num ? num[1] : j.id, who, node: j, card: c, title: c?.title || j.parts[0], act: heldAct(held), minutes: minutesOf(held),
      recommend: recommended(held), ask: ASK_OF[flat(c?.fields.urgency).toLowerCase()] || 'today', answer: c?.fields.answer || '', open: isOpen(j), day: waitDay(j),
    });
  }
  return out;
}

/** Whose line is it? The owner's own list goes by the same name (engine/aisle/true-list.mjs `mine`). */
const nameOf = (s) => String(s ?? '').split('(')[0].trim().toLowerCase();
const isMine = (l, owner) => nameOf(l.who) === nameOf(owner);
const noWait = (s) => /^(none\b|nothing$|there (at once|as soon)|your word)/i.test(flat(s) || 'none');
const long = (m) => (m > 90 ? `${Math.round(m / 30) / 2} hours` : many(m, 'minute'));
/** One line of the page, as printed → its rows. `cost` is the card's: the price, then what stops it. */
export function printLine({ n, title, minutes, act, open, why, wait, cost, recommend }) {
  return [`${n}. **${title}**${minutes ? ` (about ${long(minutes)})` : ''}`, `   ${big(stop(act))}${open ? ` Open ${open}` : ''}`,
    ...[why && `Why: ${stop(why)}`, !noWait(wait) && `Wait: ${stop(wait)}`, !nothing(cost) && `Cost: ${stop(cost)}`, `I recommend: ${stop(recommend)}`].filter(Boolean).map((x) => `   ${x}`)];
}
const costText = (l) => (nothing(l.cost) ? l.cost : `${stop(l.cost)}${flat(l.stop) ? ` ${big(stop(l.stop))}` : ''}`);
/** How many words a line may have, by the needs joined in it. */
const roomOf = (needs) => LINE_WORDS + MORE_WORDS * Math.max(0, (needs || 1) - 1);
/** How many words of a line the page prints, its web address aside. */
export const lineWords = (l) => printLine({ n: 1, title: l.title, minutes: l.minutes, act: l.act, open: '', why: l.why, wait: l.wait, cost: costText(l), recommend: l.recommend }).join(' ').trim().split(/\s+/).length;

/**
 * Where a line stands: 'over' (done, closed or put aside), 'now' (the owner can do it: their own list shows it, engine/aisle/true-list.mjs),
 * 'later' (they put it off, and its day or its job has not come), 'after' (nobody put it off, and a day or a job comes before it).
 */
const standing = (l, plan, today, done) => (!l.open ? 'over' : !(l.day > today) && !stillBefore(plan, l.node, done).length ? 'now' : /^later/i.test(l.answer) ? 'later' : 'after');
/** Who waits, however far down, for something on the shelf: it can't come while that is there. */
function heldBack(plan) {
  const jobs = byId(plan), held = new Set();
  for (let more = true; more;) { more = false; for (const n of plan.jobs) if (isOpen(n) && !held.has(n.id) && waitsFor(n).some((id) => held.has(id) || (jobs.has(id) && isAside(jobs.get(id))))) { held.add(n.id); more = true; } }
  return held;
}
/** Is a line that was put off back, its day come and what it comes after done? */
const isBack = (l, plan, today, done) => /^later/i.test(l.answer) && standing(l, plan, today, done) === 'now';
/** When a line that waits is asked, in words. */
const askedAgain = (l, plan, today, done) => {
  const after = stillBefore(plan, l.node, done);
  return after.length ? `once ${after.join(' and ')} ${after.length === 1 ? 'is' : 'are'} done${l.day > today ? `, and not before ${l.day}` : ''}` : `on ${l.day}, not before`;
};
/** Can two names be one person's? One of them is the other's beginning: "Noa" and "Noa Levi". */
const mayBeOne = (a, b) => { const [x, y] = [nameOf(a), nameOf(b)].sort((p, q) => p.length - q.length); return x !== y && `${y} `.startsWith(`${x} `); };

/** Are there lines of the page that are done and went to the plan's archive? Their cards say what they were asked for, and the plan has no row for them. */
const wereAsked = (plan, cards) => [...cards].some(([id, c]) => c.fields.need && !plan.jobs.some((j) => j.id === id));

/** The day on the calendar here, when nobody says one. */
const aDay = () => new Date().toISOString().slice(0, 10);
export function pageText(text, cards, { data = null, today = aDay(), done = [] } = {}) {
  const plan = readPlan(text);
  const every = pageLines(plan, cards);
  const owner = plan.owner?.parts[0] || every[0]?.who || 'you';
  // Another person's line is theirs, as on the owner's list (true-list.mjs `mine`): it never stands here as the owner's.
  const all = every.filter((l) => isMine(l, owner));
  const others = every.filter((l) => !isMine(l, owner) && l.open && isPersonName(l.who));
  const held = heldBack(plan), at = (...where) => all.filter((l) => !(l.open && held.has(l.id)) && where.includes(standing(l, plan, today, done)));
  // For going live a line stands here whole from the first day; any other that comes after something waits below, as it is not on their list yet.
  const live = at('after').filter((l) => l.ask === 'live'), soon = at('after').filter((l) => l.ask !== 'live');
  const now = all.filter((l) => at('now').includes(l) || live.includes(l)), later = at('later');
  if (!all.length && others.length) return `No line of the plan is for ${owner}: ${others.map((l) => `"${l.title}" is for "${l.who}"`).join(', ')}. If that is one person, write the same name in the plan's Owner line and in each "(who: ...)".`;
  if (!all.length && !wereAsked(plan, cards)) return 'The page is empty: no line of the plan waits for its owner. Run "list", then "fill".';
  const asked = [...now, ...soon], total = asked.reduce((a, l) => a + l.minutes, 0);
  const go = canGoOn(plan, every, today, done), holding = [...new Set(go.first.flatMap((j) => waitsFor(j)))].flatMap((id) => now.filter((l) => l.node.id === id).map((l) => l.n));
  const out = [`**What I need from you${/^(?:the |my )?(?:owner|user)$|^you$/i.test(owner) ? '' : `, ${owner}`}**`, '', asked.length
    ? `${many(asked.length, 'thing')}${total ? `, about ${long(total)} of yours in all${asked.every((l) => l.minutes) ? '' : ', or more'}` : ''}. ${go.any && !go.goes ? (holding.length ? `I can't build before I have ${holding.length === 1 ? 'number' : 'numbers'} ${holding.join(' and ')}: begin there.` : 'Nothing can be built before the first of them is there.')
      : `I start building now and ${asked.length === 1 ? "don't wait for it" : 'wait for none of them'}.`}`
    : `Nothing right now.${go.goes || go.unwritten ? ' I go on building.' : go.any ? ` The building waits${later.length ? ` until ${later.map((l) => l.day).filter(Boolean).sort()[0] || 'then'}` : ''}.` : ''}`];
  for (const [ask, { head }] of Object.entries(ASK)) {
    const here = now.filter((l) => l.ask === ask);
    if (!here.length) continue;
    out.push('', `**${head}**`, '');
    for (const l of here) {
      const f = l.card?.fields || {};
      const open = l.card?.steps.find((s) => s.open)?.open || '';
      out.push(...printLine({ n: l.n, title: l.title, minutes: l.minutes, act: l.act, open, why: f.why, wait: f.wait, cost: f.cost, recommend: l.recommend }));
      if (isBack(l, plan, today, done)) out.push(`   You said "later"${l.day ? `, until ${l.day}` : waitsFor(l.node).length ? ', and what it waited for is done' : ''}: here it is again.`);
    }
  }
  if (soon.length) out.push('', '**Not yet, I say when**', '', ...soon.map((l) => `${l.n}. ${l.title}${l.minutes ? ` (about ${long(l.minutes)})` : ''}: ${askedAgain(l, plan, today, done)}.`));
  if (later.length) out.push('', '**You said later**', '', ...later.map((l) => `${l.n}. ${l.title}: I ask again ${askedAgain(l, plan, today, done)}.`));
  const off = all.filter((l) => (isAside(l.node) && !isIdea(l.node) && reasonsOf(l.node).length) || (l.open && held.has(l.id)));
  if (off.length) out.push('', `**Not now, as what they belong to is not coming:** ${off.map((l) => `${l.n}. ${l.title}`).join('; ')}.`);
  if (others.length) out.push('', `**For others, not for you:** ${others.map((l) => `${l.title} (${l.who})`).join('; ')}.`);
  const no = [...notAsked(plan)].map(([id, why]) => `${data?.needs.find((n) => n.id === id)?.short || id} (${why})`);
  if (no.length) out.push('', `**Not needed from you, and why:** ${no.slice(0, NO_SHOWN).join('; ')}${no.length > NO_SHOWN ? `; and ${many(no.length - NO_SHOWN, 'more thing')}, each with its reason in the plan` : ''}.`);
  // Prices and waits are somebody else's words of a day: which day, in one line.
  const fromPage = (f, k) => !(k === 'cost' ? nothing : noWait)(f[k]) && !isGuess(f[k]) && !(f.guess || '').split(',').map((s) => s.trim()).includes(k);
  const read = now.filter((l) => /https?:/.test(l.card?.fields.read || '') && ['cost', 'wait'].some((k) => fromPage(l.card.fields, k))).flatMap((l) => l.card.fields.read.match(/\d{4}-\d{2}-\d{2}(?=: http)/g) || []).filter(isDay).sort();
  // Whoever lives elsewhere sees here that the wrong country was taken.
  const country = countryName(countryOf(plan));
  out.push('', `${read.length ? `The prices and waits are from their own pages, read ${read[0] === read.at(-1) ? `on ${read[0]}` : `between ${read[0]} and ${read.at(-1)}`}${country ? `, for ${country} where a country counts` : ''}. ` : ''}To start a line, say its number: I give you its steps one at a time. Say "later" to any line, and I ask again when you say; say "I don't have that", and I look for another way. Never write a password or a key here or in a room: I show you where it goes.`);
  return out.join('\n');
}

// ---------------------------------------------------------------- the answers

// What an answer changes in other jobs is written into their rows in words, each with an id: on the shelf in "parked:", else in the Blocks. So a row still tells what its job
// waited for by itself, and every answer reckons all rows anew from that and from what is open, closed and done now. The order in which the answers came counts for nothing.
const NEEDS = 'needs what they have not got', AFTER = 'comes after what needs', FOR = 'is only for', OURS = '"I don\'t have that"';
const REASON = new RegExp(`(?:[;,]\\s*)?(${NEEDS}|${AFTER}|${FOR}): "[^"]*" \\(([^()\\s]+)\\)`, 'g');
const BEFORE = /\s*\(before: ((?:[^()]|\([^()]*\))*)\)\s*$/, DAY_FIRST = /^\d{4}-\d{2}-\d{2}\s*,\s*/;
/** The tool's own reasons for a job's place on the shelf: it needs a line that the owner has not got or comes after what does (that line's id), or it is a line only for jobs that are not coming (their ids). */
const reasonsOf = (n) => [...field(n, 'parked').matchAll(REASON)].map((m) => ({ why: m[1], id: m[2] }));
/** What "parked:" says besides those and its "(before: ...)". */
const parkedRest = (n) => field(n, 'parked').replace(BEFORE, '').replace(REASON, '').replace(/[\s,;]+$/, '');
/** An idea that somebody put on the shelf themself: it stays there, whatever the owner has or has not got. */
const isIdea = (n) => isAside(n) && !(reasonsOf(n).length && parkedRest(n).replace(DAY_FIRST, '') === OURS && !/^step shelf\b/.test(BEFORE.exec(field(n, 'parked'))?.[1] || ''));
/** The day of a "later" goes off a line, and the day it had before comes back: the card's answer keeps that one. */
const PLACE_OF = /, in place of (\d{4}-\d{2}-\d{2})$/;
function undoLater(l) {
  if (!/^later/i.test(l.answer)) return;
  const day = PLACE_OF.exec(l.answer)?.[1];
  setField(l.node, 'waits', [...waitItems(l.node).filter((w) => !/^date\b/i.test(w)), ...(day ? [`date ${day}`] : [])].join(', ') || null);
}
/** Has the work on a job begun, or is it over? Then its words are left as they are. */
const begun = (n) => isOver(n) || statusOf(n) === 'in progress';
/** Did the owner say they have not got it? The plan says so, or the card alone, when somebody took the row's "closed:" off by hand. */
const saidNone = (l) => isClosed(l.node) || /^none\b/i.test(l.answer);
/**
 * What a job waited for by itself, before any answer (`own`), read from its row: the ids there that stand in for no other, and those that its notes and its place on
 * the shelf name. `cut`: the stand-ins that somebody took out by hand.
 */
function readRow(n) {
  const notes = blockItems(n).filter((i) => !i.ids).flatMap((i) => notesIn(i.text)), there = waitsFor(n), stands = new Set(notes.flatMap((x) => x.put));
  const own = [...there.filter((id) => !stands.has(id)), ...notes.map((x) => x.id), ...reasonsOf(n).filter((x) => x.why === NEEDS).map((x) => x.id)];
  return { notes: new Map(notes.map((x) => [x.id, x])), own: [...new Set(own)].filter((id) => id !== n.id), cut: [...stands].filter((id) => !there.includes(id)) };
}
/** The jobs that this one goes on without, as its row says. */
const partsOf = (n) => [...readRow(n).notes.values()].filter((x) => x.kind === 'without' || (x.kind === 'came' && isOpen(n))).map((x) => x.id);
const byId = (plan) => new Map(plan.jobs.map((x) => [x.id, x]));
/** The lines that the owner has not got, by id → the other way in words, '' when there is none. The card says it, and the rows for a line whose card does not. */
function shutLines(plan, cards) {
  const jobs = byId(plan), notes = plan.jobs.flatMap((x) => [...readRow(x).notes.values()]), reasons = plan.jobs.flatMap(reasonsOf).filter((x) => [NEEDS, AFTER].includes(x.why)), shut = new Map();
  for (const l of pageLines(plan, cards)) {
    if (!isClosed(l.node)) continue;
    const mine = notes.filter((x) => x.id === l.id), parked = reasons.some((x) => x.id === l.id);
    if (/^none\b/i.test(l.answer)) shut.set(l.id, oneItem(/; instead: (.*)$/.exec(l.answer)?.[1] || ''));
    else if (parked || mine.length) shut.set(l.id, parked ? '' : mine.find((x) => x.kind === 'instead')?.words || '');
  }
  // A closed line that went to the archive still keeps on the shelf who needed it.
  for (const x of reasons) if (!jobs.has(x.id)) shut.set(x.id, '');
  return shut;
}
/**
 * Every row as the answers leave it (`lines`: the ids of the page's lines; `shut`: those the owner has not got, shutLines; `answered`: the line this answer is about;
 * `archive`: the ids that went to aisle/PLAN-DONE.md, and `old`: their rows; `none`: this answer says that the line is not there; `open`: the line on the shelf that it takes off;
 * `asked`: the answered line was on the shelf, and somebody who is not there needs it;
 * `lacked`: the lines that were missing before it;
 * and when it was given, `shelf`: what this tool had put aside, id → its reasons, `apart`: what each row went on without, id → ids, and `stood`: the ids that were open).
 * - Who needs a line that has another way takes that, and waits for what the line came after: else it would start before its turn. It does not need that itself: what
 *   the owner has not got there either only drops out.
 * - Who needs one with no other way is put aside; so is a line of the owner's when all that it comes after is put aside (nobody pays for a page that is not coming; what
 *   is done counts as there), and who needs that line.
 * - A line of the owner's that nobody waits for but what is put aside, or a line they have not got, goes on the shelf too: nobody gathers photos for a page that is not
 *   coming.
 * - What a hand drops puts nothing on the shelf (who knows why it was dropped). A line that is there stays as long as the owner's line is missing that put it there (its
 *   row names it), whatever was dropped between the two. It comes back with that line, or when the job it came after goes on as another one ("superseded by b7, ..."): then
 *   it comes after that one, or is free when that one is done. Never by itself for a new job: `open` takes it off, for good. Who went there with it stays there while the
 *   thing is missing, also when the line is done for that other job: nobody posts the books because the printer is paid for cards. The same when it is answered while it is on
 *   the shelf and somebody outside needs it: the answer is for that one. When nobody outside does, it is there though what it comes after is not: news for all who went with it.
 *   Who stands outside is known until an answer about something else puts that job on the shelf too: the rows say it from then on (`outside`).
 * - A wait that was written later, for what was there already, is left as it is, a job's and a line's: whether that row goes on without it or not at all is for a hand to
 *   say, or an answer ("open" for the line on the shelf, "none" once more for the missing one). Until then the check names it.
 * - Who only comes after a job that is put aside goes on without it, and waits for what that one came after: the project neither stops for one part nor starts too
 *   early. The owner's lines that only the job put aside needed are not handed on, but what those came after is. It stays so when that job is dropped for good.
 * - Whose work has begun or is done stays with the way it took, and a line that is over keeps its row; what they came after and is closed stands there in words. An idea
 *   on the shelf stays there.
 * → what changed: put on the shelf (`put`, `idle`: lines that only those need, `inHand` with who was at work), off it (`back`, `ran` with who had been at work), going on
 * without something (`without`), waiting for it again (`waits`), on the first way again (`again`), left with the other one (`left`); `follows`: who comes after which
 * job now, in the place of which; `orphans`: lines off the shelf, and the job before them that was dropped; `stay`: who is still there, though the line of
 * this answer, which they went with, is not; `early`: who is off it, and came after a line that was done without what is back now.
 */
function settle(plan, lines, shut, today, answered, archive, { shelf, apart, stood, old = new Map(), none = false, open = '', asked = false, lacked = new Set(), outside = new Set() }) {
  const jobs = byId(plan), rows = new Map(plan.jobs.map((x) => [x, readRow(x)])), own = (id) => (jobs.has(id) ? rows.get(jobs.get(id)).own : []);
  const over = (id) => !jobs.has(id) || isOver(jobs.get(id)), was = new Set(plan.jobs.filter(isAside).map((x) => x.id));
  const named = new Map(plan.jobs.flatMap((x) => [...`${field(x, 'blocks')} ${field(x, 'parked')}`.matchAll(/"[^"]*" \(([^()\s]+)\)/g)].map((m) => [m[1], m[0]])));
  const called = (id) => (jobs.has(id) ? titled(jobs.get(id)) : named.get(id) || `"${id}" (${id})`);
  // Dropped by hand, or known nowhere: it is neither there nor coming. Lost: closed, and its row went to the archive, so what it came after stands nowhere any more.
  const nowhere = (id) => !shut.has(id) && (jobs.has(id) ? isClosed(jobs.get(id)) : old.has(id) && !isWall(old.get(id)) ? isClosed(old.get(id)) : !archive.includes(id));
  const noted = new Set([...rows.values()].flatMap((r) => [...r.notes.keys()])), lost = (id) => !jobs.has(id) && (shut.has(id) || noted.has(id));
  // The job that a closed one goes on as ("duplicate of b7, ...", "superseded by b7, ..."), itself when there is none.
  const goesOnAs = (id) => { for (const seen = new Set([id]); ;) { const k = jobs.has(id) && /^(?:duplicate\s+of|superseded\s+by)\s+(\S+?)\s*[,;:]/i.exec(field(jobs.get(id), 'closed'))?.[1]; if (!k || seen.has(k) || !(jobs.has(k) || archive.includes(k))) return id; seen.add(id = k); } };
  const ideas = new Set(plan.jobs.filter(isIdea)), aside = new Map(), idle = new Set(), left = new Set(), kept = (x) => shelf.has(x.id), here = plan.jobs.filter((x) => !ideas.has(x) && !isOver(x));
  // Not coming, for a line that is after it; whoever goes on without it already is not held by it.
  const isOff = (b) => aside.has(goesOnAs(b)) || nowhere(goesOnAs(b)), holds = (x, b) => aside.has(goesOnAs(b)) && !apart.get(x.id).includes(b);
  // Put aside by this answer, not there before it: who needs that goes along, whenever the row was written. So does a row written since when a "no" is said that keeps it
  // there (`again`), but only for that one: what else keeps it there was there before that row.
  const fresh = (b) => !shelf.has(goesOnAs(b)), again = (b) => none && !idle.has(goesOnAs(b)) && aside.get(goesOnAs(b)).has(answered), isNew = (b) => fresh(b) || again(b);
  // The owner's lines, missing still, that put a row on the shelf, as the row says.
  const still = (x) => (kept(x) ? shelf.get(x.id).filter((r) => r.why !== FOR && shut.get(r.id) === '').map((r) => r.id) : []);
  // Did it go there for one of these? '' stands for a job that was dropped since: nobody knows any more what kept that away.
  const tied = (x, ids) => still(x).filter((id) => ids.includes(id) || ids.includes(''));
  // A wait that nobody had when that went to the shelf: no note in the row speaks of it.
  const late = (x, b) => aside.has(goesOnAs(b)) && !isNew(b) && !rows.get(x).notes.has(b) && (kept(x) || stood.has(x.id));
  // A line that goes on without what is missing: its row says so, or a hand took it off the shelf.
  const freed = (x, b) => lines.has(x.id) && !kept(x) && lacked.has(b) && (rows.get(x).notes.get(b)?.kind === 'without' || (stood.has(x.id) && apart.get(x.id).includes(b)));
  // There for the line of this answer, says its row. That is taken back now, and lies on the shelf itself: then this row lies there for what that one does.
  const forThat = (x) => kept(x) && shelf.get(x.id).some((r) => r.why !== FOR && r.id === answered);
  /** Each row on the shelf with the lines that are missing for it. A job goes with every line it needs, and stays for those that it went there for; a line goes when nothing
   *  of what it comes after is coming. */
  const place = () => {
    for (let more = true; more;) {
      more = false;
      for (const x of here) {
        const all = own(x.id), line = lines.has(x.id), why = new Set([...(aside.get(x.id) || []), ...all.filter((b) => shut.get(b) === '' && !freed(x, b))]), away = all.filter((b) => aside.has(goesOnAs(b)) && (line || lines.has(b)));
        const goes = line && x.id !== open && all.length > 0 && all.every(isOff) && (kept(x) || !stood.has(x.id) ? all.some((b) => holds(x, b)) || still(x).length > 0 : all.some((b) => holds(x, b) && isNew(b)));
        const since = goes && !kept(x) && stood.has(x.id) && !all.some((b) => holds(x, b) && fresh(b));
        for (const b of away) {
          const ids = [...aside.get(goesOnAs(b))], all_ = line ? goes && !since : fresh(b) || tied(x, ids).length || (forThat(x) && (goesOnAs(b) === answered || forThat(jobs.get(goesOnAs(b)))));
          if (all_) ids.forEach((id) => why.add(id)); else if (line ? since : again(b)) why.add(answered);
        }
        if (goes && away.length < all.length) still(x).forEach((id) => why.add(id));
        if (why.size > (aside.get(x.id)?.size || 0)) { aside.set(x.id, why); more = true; }
      }
    }
  };
  place();
  // A line that was there, though nothing of what it came after is: for somebody else's sake, whatever became of it since (done, missing itself, another way). Who went to the
  // shelf with it stays there while the thing is missing. Its row says so. One that a hand took off, or that somebody outside needed while it was on the shelf, is known by its
  // own answer, and its row says it from then on. One that is missing itself frees nobody of what kept them there before: their rows go on naming that.
  const missing = (k) => shut.get(k) === '', forAnother = (b) => outside.has(b) || (b === answered && (asked || stood.has(b))), spoken = (b) => !over(b) || missing(b) || forAnother(b);
  const past = new Map([...old].filter(([id, x]) => !jobs.has(id) && isWall(x) && !isClosed(x)).map(([id, x]) => [id, readRow(x)])), rowOf = (id) => (jobs.has(id) ? rows.get(jobs.get(id)) : past.get(id));
  const without = (b, k, link) => rowOf(b).notes.get(k)?.kind === 'without' || ((link ? !over(b) || forAnother(b) : spoken(b)) && (rowOf(b).notes.get(k)?.kind === 'came' || missing(k) || aside.has(goesOnAs(k)))), notComing = (k) => isOff(k) && !idle.has(goesOnAs(k));
  // `link`: asked for the sake of a line that came after it. One that is missing itself is such a link only when its own row says that it was there for somebody else.
  // Each is reckoned once for the shelf as it stands (`reckoned` is emptied when that changes): a dense plan has more ways through it than anybody can walk. In a ring nobody is.
  const reckoned = new Map(), once = (key, empty, f) => { if (!reckoned.has(key)) { reckoned.set(key, empty); reckoned.set(key, f(empty)); } return reckoned.get(key); };
  const alone = (b, link = false) => once(`${link ? 'link' : 'alone'} ${b}`, false, () => (jobs.has(b) ? lines.has(b) && (!isClosed(jobs.get(b)) || shut.has(b)) : past.has(b)) && !aside.has(b) && rowOf(b).own.length > 0
    && (rowOf(b).own.some((k) => missing(k) && without(b, k, link)) || rowOf(b).own.every((k) => (notComing(k) && without(b, k, link)) || alone(goesOnAs(k), true))));
  const behind = (b, link = false) => once(`${link ? 'behind link' : 'behind'} ${b}`, new Set(), (all) => {
    for (const id of rowOf(b).own) { const k = goesOnAs(id), said = missing(id) && without(b, id, link); if (said) all.add(id); for (const x of aside.has(k) ? aside.get(k) : nowhere(k) ? [''] : alone(k, !said) ? [...behind(k, !said)] : []) all.add(x); }
    return all;
  });
  for (let more = true; more;) {
    more = false; reckoned.clear();
    const stay = here.filter((x) => kept(x) && x.id !== open && (!lines.has(x.id) || own(x.id).every((b) => isOff(b) || alone(goesOnAs(b))))).map((x) => [x, own(x.id).map(goesOnAs).filter((b) => alone(b)).flatMap((b) => tied(x, [...behind(b)]))]);
    for (const [x, ids] of stay) { const why = new Set([...(aside.get(x.id) || []), ...ids]); if (why.size > (aside.get(x.id)?.size || 0)) { aside.set(x.id, why); more = true; } }
    if (more) place();
  }
  // The rows that such a wait holds, and who needs a line that it holds: they can't go on.
  const heldBy = (x, but = '') => own(x.id).some((b) => b !== but && (late(x, b) || (lines.has(b) && left.has(b))));
  for (let more = true; more;) {
    more = false;
    for (const x of here) if (!aside.has(x.id) && !left.has(x.id) && heldBy(x)) { left.add(x.id); more = true; }
  }
  // What stands for the job `x` in the place of a line that has another way (`way`), or of a job that is put aside or dropped: what it came after, through all that is not
  // there itself. For one that is lost it is what the rows say that name it, and for one that is dropped that too, as its own row may say less by now. What a hand took
  // out of the row (`cut`) stays in the note alone, and nothing comes in its place.
  const inPlaceOf = (x, id, way) => {
    const { cut, notes } = rows.get(x), said = (n, b) => rows.get(n)?.notes.get(b)?.put || [], todo = [[id, way, x]], seen = new Set(), out = new Set();
    for (const [b, line, by] of todo) for (const k of goesOnAs(b) !== b ? [goesOnAs(b)] : [...own(b), ...(lost(b) || (jobs.has(b) && nowhere(b)) ? [...said(x, id), ...said(by, b)] : [])]) {
      if (cut.includes(k)) { out.add(k); continue; }
      const on = shut.has(k) || lost(k) ? line : aside.has(k) || nowhere(k) || (!line && lines.has(k) && !over(k)) ? false : null;
      if (on === null) { if (jobs.has(k) && !(lines.has(k) && over(k))) out.add(k); } else if (!seen.has(k + on)) { seen.add(k + on); todo.push([k, on, jobs.get(b)]); }
    }
    return [...out];
  };
  // The lines that nobody waits for any more, by itself or in the place of another line. Whoever names one is not coming either, so this changes nobody else's place.
  const inPlace = here.map((x) => [x.id, own(x.id).filter((b) => shut.get(b) || (begun(x) && rows.get(x).notes.get(b)?.kind === 'instead')).flatMap((b) => inPlaceOf(x, b, true)).filter((k) => !rows.get(x).cut.includes(k))]);
  for (let more = true; more;) {
    more = false;
    for (const x of here) {
      if (!lines.has(x.id) || aside.has(x.id) || inPlace.some(([y, held]) => !aside.has(y) && held.includes(x.id))) continue;
      // Who hangs on something else counts only for a line that lies there already: a new one would go though that job needs it.
      const who = plan.jobs.filter((y) => statusOf(y) !== 'done' && !ideas.has(y) && own(y.id).includes(x.id)), there = kept(x) && shelf.get(x.id).some((r) => r.why === FOR);
      if (who.length && who.every((y) => isClosed(y) || aside.has(y.id) || (x.id === open ? kept(x) && heldBy(y, x.id) : there && left.has(y.id))) && (there || who.some((y) => shut.has(y.id) || aside.has(y.id)))) { aside.set(x.id, new Set(who.map((y) => y.id))); idle.add(x.id); more = true; }
    }
  }
  // The lines on the shelf because all that they come after is not coming. Their rows say so in words and wait for none of it: so it stays known when a hand drops one of those jobs for good.
  const after = new Set(plan.jobs.filter((x) => lines.has(x.id) && aside.has(x.id) && !idle.has(x.id) && !own(x.id).some((b) => shut.get(b) === '')).map((x) => x.id));
  reckoned.clear();
  const out = { put: [], idle: [], inHand: [], back: [], ran: [], without: [], waits: [], again: [], left: [], follows: [], orphans: [], stay: [], early: [] };
  for (const x of plan.jobs) {
    const row = rows.get(x), away = aside.has(x.id) || ideas.has(x), stays = begun(x) && !away, notes = [];
    const note = (id, kind, words = '') => notes.push({ kind, id, words, put: kind === 'came' ? [] : (isOver(x) ? (row.notes.get(id)?.put || []).filter((k) => !(jobs.has(k) && isClosed(jobs.get(k)))) : inPlaceOf(x, id, kind === 'instead')).filter((k) => k !== x.id && !row.own.includes(k)) });
    for (const b of row.own) {
      const had = row.notes.get(b), gone = shut.has(b), dropped = nowhere(b) && ['without', 'came'].includes(had?.kind), off = gone || dropped || aside.has(b);
      if (after.has(x.id)) note(b, 'came');
      else if (!jobs.has(b)) { if (had && (had.kind !== 'came' || isOver(x) || !old.has(b) || isClosed(old.get(b)))) note(b, had.kind, had.words); }
      else if (late(x, b)) continue;
      // Done with something else of what it came after, it went on without the rest by itself: a later "no" to that says nothing about it.
      else if (isOver(x) && lines.has(x.id) && had?.kind === 'without' && b === answered && missing(b) && !lacked.has(b) && row.own.some((k) => k !== b && !isOff(k) && !missing(k))) note(b, 'came');
      else if (stays && had && had.kind !== 'came') { note(b, had.kind, had.words); if (!off && !lines.has(x.id) && (b === answered || was.has(b))) out.left.push(x); }
      else if (!off) continue;
      else if (isOver(x)) { if (forAnother(x.id) && (missing(b) || notComing(b)) && alone(x.id)) note(b, 'without'); else if (gone || dropped) note(b, 'came'); }
      else if (gone && shut.get(b)) note(b, 'instead', (had && b !== answered && had.words) || shut.get(b));
      else if (lines.has(x.id) && aside.has(x.id) && (gone || !(idle.has(x.id) || idle.has(b)))) note(b, 'came');
      else if (gone && lines.has(x.id) && !away) note(b, 'without');
      else if (!gone && (!away || dropped || (aside.has(x.id) && !idle.has(b) && !(lines.has(b) && !lines.has(x.id))))) note(b, 'without');
    }
    const ids = row.own.filter((b) => !shut.has(b) && !notes.some((n) => n.id === b));
    for (const k of notes.flatMap((n) => n.put)) if (!ids.includes(k) && !row.cut.includes(k)) ids.push(k);
    if (!away && !isOver(x) && notes.some((n) => n.kind === 'without' && aside.has(n.id) && (!row.notes.has(n.id) || was.has(x.id)))) out.without.push(x);
    for (const n of notes) { const k = goesOnAs(n.id); if (!away && k !== n.id && n.put.includes(k) && !row.notes.get(n.id)?.put.includes(k)) out.follows.push([x, jobs.get(k), called(n.id)]); }
    const off = (kind) => !isOver(x) && !away && [...row.notes.values()].some((n) => n.kind === kind && !notes.some((m) => m.id === n.id));
    if (off('instead')) out.again.push(x);
    if (off('without')) out.waits.push(x);
    setWaits(x, ids, notes, called);
    shelve(x, isOver(x) || !away ? [] : ideas.has(x) ? row.own.filter((b) => shut.get(b) === '').map((id) => ({ why: NEEDS, id })) : [...aside.get(x.id)].map((id) => ({ why: idle.has(x.id) ? FOR : row.own.includes(id) ? NEEDS : AFTER, id })), called, today, out);
    if (out.back.includes(x) && lines.has(x.id)) for (const b of row.own) if (nowhere(goesOnAs(b))) out.orphans.push([x, called(b)]);
  }
  // Who went to the shelf with the line of this answer, and is there still though that is not: nothing else of theirs is there or missing.
  if (!aside.has(answered)) for (const y of here) if (kept(y) && aside.has(y.id) && !idle.has(y.id) && own(y.id).includes(answered) && !own(y.id).some((b) => shut.get(b) === '' || (!lines.has(y.id) && lines.has(b) && aside.has(goesOnAs(b))))) out.stay.push([y]);
  const missed = (b) => once(`missed ${b}`, new Set(), (all) => {
    if (jobs.has(b) ? lines.has(b) && statusOf(jobs.get(b)) === 'done' : past.has(b)) for (const k of rowOf(b).own.map(goesOnAs)) for (const x of jobs.has(k) && !over(k) && !isOff(k) ? [k] : [...missed(k)]) all.add(x);
    return all;
  });
  for (const y of out.back) for (const b of own(y.id)) for (const k of missed(b)) if (!own(y.id).includes(k)) out.early.push([y, jobs.get(b) || old.get(b), jobs.get(k)]);
  return out;
}
/** A job's place on the shelf, and the tool's reasons for it: put there, kept with other reasons, or taken off when none is left. */
function shelve(x, reasons, called, today, out) {
  const parked = field(x, 'parked'), had = reasonsOf(x), same = (a, b) => a.id === b.id && a.why === b.why;
  if (had.length === reasons.length && had.every((a) => reasons.some((b) => same(a, b)))) return;
  const said = [...had.filter((a) => reasons.some((b) => same(a, b))), ...reasons.filter((b) => !had.some((a) => same(a, b)))].map((r) => `${r.why}: ${called(r.id)}`).join('; ');
  const rest = parkedRest(x), before = BEFORE.exec(parked), onShelf = /^shelf$/i.test(field(x, 'step'));
  if (said && onShelf && parked) setField(x, 'parked', `${rest}${/^\d{4}-\d{2}-\d{2}\s*,\s*["“].+?["”]\s*,\s*\S/.test(rest) ? ';' : ','} ${said}${before?.[0] || ''}`);
  else if (said) {
    const agent = field(x, 'agent'), by = /^(?:none|-|)$/i.test(agent) ? '' : agent, atWork = statusOf(x) === 'in progress';
    const first = [field(x, 'step') && `step ${field(x, 'step')}`, atWork && `in progress${by ? ` by ${oneItem(by).replace(/[()]/g, '')}` : ''}`, statusOf(x) === 'blocked' && 'blocked'].filter(Boolean).join(', ');
    if (!onShelf) (reasons[0].why === FOR ? out.idle : out.put).push(x);
    if (atWork) out.inHand.push([x, by]);
    setField(x, 'step', 'shelf');
    setField(x, 'status', 'not started');
    if (by) setField(x, 'agent', 'none');
    setField(x, 'parked', `${today}, ${OURS}, ${said}${first ? ` (before: ${first})` : ''}`);
  } else if (rest.replace(DAY_FIRST, '') !== OURS) setField(x, 'parked', rest + (before?.[0] || ''));
  else {
    const [, step = null] = /^step ([^\s,]+)/.exec(before?.[1] || '') || [], ran = /(?:^|, )in progress(?: by (.*))?$/.exec(before?.[1] || '');
    setField(x, 'parked', null);
    if (onShelf) setField(x, 'step', step);
    if (onShelf && isOpen(x) && /(?:^|, )blocked$/.test(before?.[1] || '')) setField(x, 'status', 'blocked');
    if (ran) out.ran.push([x, ran[1] || '']);
    if (onShelf && isOpen(x)) out.back.push(x);
  }
}
/** Takes a line's own answer back; what it changed in other jobs goes back as their rows are reckoned anew → the jobs whose work was built on what was seen. */
function takeBack(plan, l) {
  const j = l.node, done = statusOf(j) === 'done', built = done ? plan.jobs.filter((x) => x !== j && begun(x) && !isClosed(x) && waitsFor(x).includes(j.id)) : [];
  if (done) setField(j, 'evidence', field(j, 'evidence').replace(/(?:^|;\s*)seen: [^;]*$/, '') || null);
  setField(j, 'status', l.ask === 'live' ? 'not started' : 'blocked');
  setField(j, 'closed', null);
  undoLater(l);
  return built;
}

/** The most characters of a reason, of what was seen, of the other way: it stands in the plan, on the card and in the room. */
const ANSWER_MOST = 200;
/** An answer to a line, written into the plan and its card → { text, id, answer, said: [lines for the assistant], problems }. */
export function answerPlan(text, cards, ref, how, { today = aDay(), on = '', why = '', seen = '', instead = '', park = false, done = [], past = '' } = {}) {
  const plan = readPlan(text), old = byId(readPlan(past));
  const fail = (p) => ({ text, card: null, said: [], problems: [p] });
  const key = low(ref ?? '').trim();
  const name = (x) => `${x.id} "${x.parts[0]}"`, names = (list) => list.map(name).join(', ');
  const hits = plan.jobs.filter((x) => [key, `w${key}`].includes(low(x.id)));
  if (!hits.length) return fail(done.some((id) => [key, `w${key}`].includes(low(id))) ? `line ${ref} is over and went to aisle/PLAN-DONE.md: put its row back into the plan first, then answer it` : `the page has no line ${ref}`);
  if (hits.length > 1) return fail(new Set(hits.map((x) => low(x.id))).size > 1 ? `"${ref}" is ${hits.map(name).join(' and ')}: say the id of the one you mean` : `the id ${hits[0].id} stands on ${hits.length} jobs of the plan, ${hits.map((x) => `"${x.parts[0]}"`).join(' and ')}: give the one that is no line of the page another id, there and in the Blocks that mean it`);
  const [j] = hits;
  const l = pageLines(plan, cards).find((x) => x.node === j);
  if (!l) return fail(`${name(j)} is no line of the page (a job of type wall, held by a person)`);
  if (!l.card) return fail(`line ${l.n}, "${l.title}", has no card, and the answer stands there: write aisle/missions/${l.id}.md first`);
  if (!['later', 'none', 'done', 'open'].includes(how)) return fail(`"${how}" is no answer: later, none, done or open`);
  for (const [k, v, of] of [['on', on, 'later'], ['why', why, 'later none'], ['seen', seen, 'done'], ['instead', instead, 'none'], ['park', park, 'none']]) {
    if (v && !of.split(' ').includes(how)) return fail(`"${how}" takes no --${k}: that goes with "${of.replace(' ', '" and "')}"`);
    const bad = v && v !== true && (badAnswer(v, { life: k === 'why' }) || ([...flat(v)].length > ANSWER_MOST ? `is ${[...flat(v)].length} characters, at most ${ANSWER_MOST}: say it shorter` : ''));
    if (bad) return fail(`--${k} ${bad}`);
  }
  if (instead && park) return fail('--instead and --park at once: the jobs take the other way, or they are left out for now');
  if (statusOf(j) === 'done' && how !== 'open' && !/^none\b/i.test(l.answer)) return fail(`line ${l.n}, "${l.title}", is answered already: ${l.answer || 'done'}. To take that back: answer ${l.n} open`);
  const onShelf = isAside(j) && !isIdea(j), whyAside = () => `${reasonsOf(j).some((x) => x.why === NEEDS) ? 'needs what they have not got' : `${reasonsOf(j)[0]?.why === FOR ? 'is only for' : 'comes only after'} what is not coming`} (${reasonsOf(j).filter((x, _, all) => x.why === NEEDS || !all.some((y) => y.why === NEEDS)).map((x) => name(plan.jobs.find((y) => y.id === x.id) || { id: x.id, parts: [x.id] })).join(', ')})`;
  if (isAside(j) && how === 'open' && isIdea(j)) return fail(`line ${l.n}, "${l.title}", is an idea on the shelf: who put it there takes it off`);
  if (isAside(j) && how === 'later' && !onShelf) return fail(`line ${l.n}, "${l.title}", is an idea on the shelf: there is nothing to put off`);
  if (how === 'later' && on && !isDay(on)) return fail(`--on ${on} is no day (2027-01-10)`);
  const day = on || addDays(today, l.ask === 'live' ? LIVE_DAYS : 7);
  if (how === 'later' && day <= today) return fail(`--on ${day} is not after today (${today})`);
  if (how === 'done' && flat(seen).length < 3) return fail(`look first, then say what you saw: --seen "..." (${l.card.fields['done when'] || field(j, 'done when')})`);
  const [, covers = '', way = ''] = /^(all|part|nothing): (.*)$/.exec(l.card.fields['without it'] || '') || [];
  const said = [], lines = new Set(pageLines(plan, cards).map((x) => x.id)), shut = shutLines(plan, cards);
  const shelf = new Map(plan.jobs.filter((x) => isAside(x) && !isIdea(x)).map((x) => [x.id, reasonsOf(x)]));
  const apart = new Map(plan.jobs.map((x) => [x.id, partsOf(x).filter((id) => !waitsFor(x).includes(id))])), stood = new Set(plan.jobs.filter(isOpen).map((x) => x.id)), asks = how !== 'open' && plan.jobs.some((x) => x !== j && isOpen(x) && waitsFor(x).includes(j.id));
  const lacked = new Set([...shut].filter(([, way]) => way === '').map(([id]) => id));
  // Answered twice: its closed row says itself that it was for somebody who is not there.
  let asked = asks && onShelf;
  const forOthers = saidNone(l) && [...readRow(j).notes.values()].some((n) => n.kind === 'without');
  // A job written since that needs a line they have not got stands outside until any answer puts it on the shelf for that. From then on nobody would know it: so the line is
  // reckoned once on a copy as the same "no" once more would leave it. It is there for somebody else's sake now, and who lies there for it lies there for what it came after.
  // The same for the line of this answer, when it is opened again: the job that stands outside needs it.
  const outside = new Set(), opens = ['open', 'later'].includes(how);
  for (const b of plan.jobs) if ((b !== j || opens) && lacked.has(b.id) && plan.jobs.some((x) => isOpen(x) && waitsFor(x).includes(b.id))) {
    const twin = readPlan(text), it_ = twin.jobs.find((x) => x.id === b.id), there = new Map(shut);
    setField(it_, 'status', 'blocked'); setField(it_, 'closed', null); there.delete(b.id);
    settle(twin, lines, there, today, b.id, done, { shelf, apart, stood, old, lacked });
    if (!isAside(it_) || isIdea(it_)) continue;
    outside.add(b.id);
    for (const x of twin.jobs) if (shelf.has(x.id) && isAside(x)) shelf.set(x.id, [...shelf.get(x.id), ...reasonsOf(x).filter((r) => r.why !== FOR)]);
  }
  const reckon = (more) => settle(plan, lines, shut, today, j.id, done, { shelf, apart, stood, old, asked, lacked, outside, ...more });
  const besides = (list) => list.filter((x) => x !== j), it = (list, one, more) => (list.length === 1 ? one : more);
  // A line that only the shelf needs, and who on the shelf needs this one.
  const idleSaid = (list) => (list.length ? ` ${names(list)} ${it(list, 'is', 'are')} only for what is not coming, so ${it(list, 'it goes', 'they go')} on the shelf too and ${it(list, 'is', 'are')} not asked for.` : '');
  const nobody = (waited = 'waited') => { const on = plan.jobs.filter((x) => x !== j && isAside(x) && readRow(x).own.includes(j.id)); return on.length ? `Only what is on the shelf already needs it: ${names(on)}.` : `No job ${waited} for it.`; };
  const offByHand = (list, more = '') => { const those = list.filter((x) => !lines.has(x.id)); return those.length ? ` If ${those.length === list.length ? it(those, 'it goes', 'one of them goes') : `${names(those)} ${it(those, 'goes', 'go')}`} on all the same, take "step" and "parked" out of its row${more}.` : ''; };
  const beside = (r) => [...(r.stay.length ? [`Still on the shelf: ${names(r.stay.map(([x]) => x))}, as what ${it(r.stay, 'it was', 'they were')} put aside for is still missing.${offByHand(r.stay.map(([x]) => x))}`] : []), ...r.follows.map(([x, k, of]) => `${name(x)} comes after ${name(k)} now, which took the place of ${of}.`),
    ...r.early.map(([x, k, of]) => `${name(x)} comes after ${name(k)}, and that was done without ${name(of)}: write ${of.id} into its Blocks if it has to wait for that.`),
    ...r.orphans.filter(([x]) => x !== j).map(([x, of]) => { const by = plan.jobs.filter((y) => isOpen(y) && waitsFor(y).includes(x.id)); return `${name(x)} came after ${of}, which was dropped meanwhile: ${by.length ? `${names(by)} ${it(by, 'needs', 'need')} it still; if not, drop it too` : 'if nobody needs it any more, drop it too'}.`; })];
  const waitAgain = (list) => (list.length ? `${names(list)} ${it(list, 'waits', 'wait')} again for what is back.` : '');
  /** What else a reckoning moved, in sentences, but for the lists that are said already. */
  const others = (r, but) => {
    const said_ = new Set(but.flatMap((k) => r[k])), of = (k) => besides(r[k]).filter((x) => !said_.has(x)), [back, put, idle, without, waits] = ['back', 'put', 'idle', 'without', 'waits'].map(of);
    return [back.length && `Off the shelf: ${names(back)}.`, put.length && `Put aside with what is not coming: ${names(put)}.`, idleSaid(idle).trim(),
      without.length && `${names(without)} ${it(without, 'goes', 'go')} on without what is on the shelf.`, waitAgain(waits), ...beside(r)].filter(Boolean);
  };
  if (how === 'open' && !isOver(j) && !l.answer && !onShelf) {
    const r = reckon();
    if (!isAside(j)) return fail(`line ${l.n}, "${l.title}", has no answer to take back`);
    said.push([`Line ${l.n}, "${l.title}", is on the shelf now, and not asked for: it ${whyAside()}.`, ...others(r, [])].join(' '));
    for (const n of plan.jobs) writeBack(plan, n);
    return { text: plan.lines.join(plan.eol), id: j.id, answer: '', said, problems: [] };
  }
  // On the shelf: a job that needs it may have come since, or its place in a row was changed by hand. A "later" of its own stands as it is.
  let besideIt = [];
  if (['open', 'later'].includes(how) && onShelf && !/^none\b/i.test(l.answer)) {
    const whyThere = whyAside(), missing = reasonsOf(j).filter((x) => x.why === NEEDS).map((x) => pageLines(plan, cards).find((y) => y.id === x.id)).filter(Boolean), r = reckon(how === 'open' ? { open: j.id } : {});
    besideIt = others(r, []);
    const there = plan.jobs.filter((x) => x !== j && isAside(x) && !isIdea(x) && readRow(x).own.includes(j.id));
    const waits = plan.jobs.filter((x) => x !== j && isOpen(x) && waitsFor(x).includes(j.id));
    if (isAside(j) && how === 'open' && (missing.length || !waits.length)) return fail(`line ${l.n}, "${l.title}", stays on the shelf: it ${whyThere}. ${missing.length ? `It comes back with ${missing.map((x) => `"answer ${x.n} done"`).join(' and ')}` : `When a job needs it after all, write ${j.id} into that job's Blocks first${there.length ? `; ${names(there)} ${it(there, 'has', 'have')} it there and ${it(there, 'is', 'are')} on the shelf too.${offByHand(there, ' and answer again')}`.replace(/\.$/, '') : ''}`}`);
    const alone = [...readRow(j).notes.values()].filter((n) => n.kind === 'without').map((n) => name(plan.jobs.find((x) => x.id === n.id) || { id: n.id, parts: [n.id] }));
    const goes = alone.length ? `goes on without ${alone.join(' and ')}, which ${it(alone, 'is', 'are')} not coming` : '';
    // Who needs it waits for something else that is on the shelf: from now on this line comes off with that.
    if (isAside(j) && how === 'open') said.push([`Line ${l.n}, "${l.title}", ${goes ? `${goes}, but it ` : ''}stays on the shelf for now: ${names(waits)} ${it(waits, 'needs', 'need')} it, and ${it(waits, 'waits', 'wait')} for something else that is there too. The check names it.`, ...besideIt].join(' '));
    if (!isAside(j)) said.push([`Line ${l.n}, "${l.title}", is off the shelf${goes ? `, and ${goes}` : ''}.`, ...besideIt, /^later/i.test(l.answer) && how === 'open' && `It was put off${waitDay(j) ? ` until ${waitDay(j)}` : ''}, and that stands: "answer ${l.n} open" once more takes it back.`].filter(Boolean).join(' '));
    if (how === 'open') { for (const n of plan.jobs) writeBack(plan, n); return { text: plan.lines.join(plan.eol), id: j.id, answer: l.answer, said, problems: [] }; }
  }
  /** What is other now than before this answer. One after a "none" is reckoned twice, first as if that had not been said (`first`): then the rows themselves say it. */
  const since = (r) => {
    if (!first) return r;
    const either = (k) => plan.jobs.filter((x) => first[k].includes(x) || r[k].includes(x)), pairs = (k, ok) => [...new Map([...first[k], ...r[k]].map((p) => [p.map((z) => z?.id || z).join(' '), p])).values()].filter(([x]) => ok(x));
    const fresh = plan.jobs.filter((x) => isAside(x) && !isIdea(x) && !shelf.has(x.id)), isFor = (x) => reasonsOf(x)[0]?.why === FOR, had = (x) => apart.get(x.id);
    return { back: plan.jobs.filter((x) => shelf.has(x.id) && isOpen(x)), put: fresh.filter((x) => !isFor(x)), idle: fresh.filter(isFor), without: either('without').filter((x) => isOpen(x) && partsOf(x).some((id) => shelf.has(x.id) || !had(x).includes(id))),
      waits: plan.jobs.filter((x) => isOpen(x) && had(x).some((id) => !partsOf(x).includes(id))), again: either('again').filter(isOpen), left: either('left'), inHand: pairs('inHand', isAside), ran: pairs('ran', isOpen), follows: pairs('follows', isOpen), orphans: pairs('orphans', isOpen), stay: pairs('stay', isAside), early: pairs('early', isOpen) };
  };
  const leftSaid = (r) => { const list = plan.jobs.filter((x) => built.includes(x) || r.left.includes(x)); return list.length && `Left as they are, since their work has begun or is done: ${names(list)}; see whether they need a job now.`; };
  /** All that an answer moved, but for a "none": that says it in its own words. */
  const moves = (r) => {
    const [back, put, idle, again, waits, without] = [r.back, r.put, r.idle, r.again, r.waits, r.without].map(besides), stay = kept.filter((x) => isAside(x) && !r.idle.includes(x) && !r.stay.some(([y]) => y === x));
    return [back.length && `Off the shelf: ${names(back)}.`, put.length && `Put aside with what is not coming: ${names(put)}.`, idleSaid(idle).trim(), again.length && `Back to the first way: ${names(again)}; read each one's title and Done when.`,
      waitAgain(waits), stay.length && `Still on the shelf, for something else: ${names(stay)}.`, leftSaid(r),
      r.ran.length && `Somebody was at work on ${r.ran.map(([x, who]) => `${name(x)}${who ? ` (${who})` : ''}`).join(', ')} when ${it(r.ran, 'it was', 'they were')} put aside: look what is there before ${it(r.ran, 'it starts', 'they start')} again.`,
      without.length && `${names(without)} ${it(without, 'goes', 'go')} on without what is still on the shelf.`, ...beside(r)].filter(Boolean);
  };
  // The same "no" once more, and no reason with it: the first one's stays, and its day.
  const [, noDay = today, noWhy = flat(why)] = (how === 'none' && !why && (/^dropped, .* has not got it \((\d{4}-\d{2}-\d{2})\)(?:: (.*))?$/.exec(field(j, 'closed')) || /^none, said (\d{4}-\d{2}-\d{2})(?:: (.*))?$/i.exec(l.answer.replace(/; instead: .*$/i, '')))) || [];
  // The owner has it after all, or wants it another way: first all is as if their last answer had not been.
  let first = null, kept = [], built = [];
  if (how === 'open' || saidNone(l)) {
    kept = plan.jobs.filter((x) => x !== j && reasonsOf(x).some((r) => r.id === j.id));
    const putOff = !saidNone(l) && statusOf(j) !== 'done';
    built = takeBack(plan, l);
    shut.delete(j.id);
    first = reckon(opens && outside.has(j.id) ? { open: j.id } : {});
    asked = (asks || forOthers) && isAside(j) && !isIdea(j);
    for (const x of plan.jobs) if (shelf.has(x.id) && isAside(x)) shelf.set(x.id, [...shelf.get(x.id), ...reasonsOf(x).filter((r) => r.why !== FOR)]);
    if (putOff) first.stay = [];
    // With "none" in other words, and with "done", it is said below what stands after it: this would say the opposite first.
    if (how === 'open' || how === 'later') said.push([`Line ${l.n}, "${l.title}", is open again${isAside(j) ? `, and on the shelf: ${reasonsOf(j)[0]?.why === FOR ? 'it is only for what is not coming' : 'it comes after what is not coming'} (${reasonsOf(j).map((x) => name(plan.jobs.find((y) => y.id === x.id) || { id: x.id, parts: [x.id] })).join(', ')})` : ''}.`, ...moves(first)].join(' '));
    l.answer = ''; l.open = isOpen(j); l.day = waitDay(j);
  }
  const waiting = () => plan.jobs.filter((x) => x !== j && isOpen(x) && waitsFor(x).includes(j.id));
  const behind = waiting();
  let answer = '';
  if (how === 'later') {
    const had = /^later/i.test(l.answer) ? PLACE_OF.exec(l.answer)?.[1] : waitDay(j);
    setField(j, 'status', 'not started');
    setField(j, 'waits', [...waitItems(j).filter((w) => !/^date\b/i.test(w)), `date ${day}`].join(', '));
    answer = `later, said ${today}${why ? `: ${flat(why)}` : ''}; asked again on ${day}${had ? `, in place of ${had}` : ''}`;
    // On the shelf nobody is asked for it now; the day is kept for when it is back, as if it had been said before.
    if (isAside(j)) {
      setField(j, 'parked', field(j, 'parked').replace(BEFORE, (m, words) => { const left = words.split(', ').filter((w) => w !== 'blocked').join(', '); return left ? ` (before: ${left})` : ''; }));
      said.push(`Line ${l.n}, "${l.title}", ${whyAside()}, so nobody asks for it now. The day is kept: should it be needed again, ${l.who} is asked on ${day}, not before.${besideIt.map((x) => ` ${x}`).join('')}`);
      for (const n of plan.jobs) writeBack(plan, n);
      return { text: plan.lines.join(plan.eol), id: j.id, answer, said, problems: [] };
    }
    said.push(`Line ${l.n}, "${l.title}", waits until ${day}. It is off ${l.who}'s list and comes back by itself ${askedAgain({ node: j, day }, plan, today, done).replace(/, not before$/, '')}; don't ask before.`);
    // The jobs that come after those, however far down: they wait too, though they don't name the line.
    const further = new Set(behind);
    for (const x of further) for (const y of plan.jobs) if (y !== j && isOpen(y) && waitsFor(y).includes(x.id)) further.add(y);
    const untouched = plan.jobs.filter((x) => isOpen(x) && x !== j && !/^wall$/i.test(field(x, 'type')) && !further.has(x)).length, more = further.size - behind.length;
    said.push(`${behind.length ? `${many(behind.length, 'job')} ${behind.length === 1 ? 'waits' : 'wait'} with it: ${names(behind)}${more ? `, and ${many(more, 'job')} after ${behind.length === 1 ? 'it' : 'them'}` : ''}` : nobody('waits').replace(/\.$/, '')}. ${many(untouched, 'other job')} ${untouched === 1 ? 'does' : 'do'} not need it.`);
    const round = first ? [] : others(reckon(), []);
    if (round.length) said.push(round.join(' '));
    if (!noWait(l.card.fields.wait)) said.push(`Say this to ${l.who} once: after it starts there is still a wait (${l.card.fields.wait}).`);
  } else if (how === 'none') {
    if (behind.length && !instead && !park && covers !== 'nothing') return fail(`${names(behind)} ${behind.length === 1 ? 'needs' : 'need'} it, so choose: --instead '${(way || '<the other way>').replace(/'/g, '’')}'${covers === 'part' ? ' (it covers a part)' : ''}, or --park to leave ${behind.length === 1 ? 'that job' : 'those jobs'} out for now`);
    setField(j, 'status', 'not started');
    undoLater(l);
    setField(j, 'closed', `dropped, ${l.who} has not got it (${noDay})${noWhy ? `: ${noWhy.replace(/\|/g, '/')}` : ''}`);
    answer = `none, said ${noDay}${noWhy ? `: ${noWhy.replace(/;(\s*instead:)/gi, ',$1')}` : ''}${instead ? `; instead: ${flat(instead)}` : ''}`;
    shut.set(j.id, instead ? oneItem(instead) : '');
    const stoodIn = behind.map((x) => [x, readRow(x)]).filter(([, row]) => !row.own.includes(j.id)).map(([x, row]) => [x, [...row.notes.values()].filter((n) => n.kind === 'instead' && n.put.includes(j.id))]).filter(([, of]) => of.length);
    const r = since(reckon({ none: true })), left = leftSaid(r);
    if (left) said.push(left);
    r.put.sort((a, b) => behind.includes(b) - behind.includes(a));
    said.push(`Line ${l.n}, "${l.title}", is closed${noWhy ? ` (${noWhy})` : ''}. Nobody asks for it again. If ${l.who} has it one day after all, "answer ${l.n} done" takes back all that this changes now.`);
    const inHand = r.inHand.map(([x, who]) => `${name(x)}${who ? ` (${who})` : ''}`), after = besides(r.without).filter((x) => !shelf.has(x.id) && partsOf(x).some((id) => r.put.some((y) => y.id === id))), without = after.length ? ` ${many(after.length, 'job')} after ${it(r.put, 'it', 'them')} ${it(after, 'goes', 'go')} on without: ${names(after)}.` : '';
    r.without = r.without.filter((x) => !after.includes(x));
    const atWork = inHand.length ? ` Somebody is at work on ${inHand.join(', ')}: tell them.` : '';
    if (instead) {
      // Who takes the other way, on the shelf too; what the line came after holds them in its place, and the other way may not need that.
      const takes = plan.jobs.filter((x) => x !== j && !isOver(x) && readRow(x).notes.get(j.id)?.kind === 'instead'), held = plan.jobs.filter((x) => takes.some((y) => readRow(y).notes.get(j.id).put.includes(x.id))), back = besides(r.back);
      const inPlace = held.length ? ` ${it(takes, 'It waits', 'They wait')} for what that line came after, ${names(held)}: take it out of ${it(takes, 'its', 'their')} Blocks where the other way does not need it.` : '';
      said.push(`${takes.length ? `${many(takes.length, 'job')} take${it(takes, 's', '')} the other way now (${flat(instead)}): ${names(takes)}. Read each one's title and Done when, and change them to fit.${inPlace}` : nobody()}${back.length ? ` Off the shelf: ${names(back)}.` : ''}${r.put.length ? ` Put aside with what is not coming: ${names(r.put)}.` : ''}${idleSaid(r.idle)}${without}${atWork}${others(r, ['back', 'put', 'idle']).map((x) => ` ${x}`).join('')}`);
    }
    else {
      const mine = r.put.filter((x) => reasonsOf(x).some((q) => q.id === j.id)), rest = { ...r, put: r.put.filter((x) => !mine.includes(x)) };
      said.push(mine.length ? [`${many(mine.length, 'job')} put aside, since ${it(mine, 'it needs', 'they need')} it: ${names(mine)}.${idleSaid(r.idle)}${without}${atWork}`, ...others(rest, ['idle'])].join(' ') : [nobody(), ...others(r, [])].join(' ') + atWork);
      if (covers === 'nothing') said.push(`There is no way round it (${way}): tell ${l.who} in one line what the project can't do now.`);
    }
    for (const [x, of] of stoodIn) if (isOpen(x)) said.push(`${name(x)} waited for it too, in the place of ${of.map((n) => `${n.id} (${n.words})`).join(' and ')}: see whether that still works now; if not, put that job aside as well.`);
  } else if (how === 'done') {
    setField(j, 'status', 'done');
    undoLater(l);
    const told = moves(since(reckon())), now = waiting();
    // An idea that is done is off the shelf too.
    if (/^shelf$/i.test(field(j, 'step'))) { setField(j, 'step', null); setField(j, 'parked', null); }
    if (told.length) said.push(told.join(' '));
    const had = field(j, 'evidence').replace(/^none recorded\b[\s;]*/i, '');
    setField(j, 'evidence', `${had ? `${had}; ` : ''}seen: ${flat(seen).replace(/;/g, ',').replace(/\s*\|\s*/g, ', ')} (${today})`);
    answer = `done, seen ${today}: ${flat(seen)}`;
    // Free is only what nothing else holds: no other job, day, person or word of its own.
    const holds = now.map((x) => [x, holdsOf(plan, x, today, done)]);
    const free = holds.filter(([, h]) => !h.length).map(([x]) => x), held = holds.filter(([, h]) => h.length);
    said.push(`Line ${l.n}, "${l.title}", is done. ${now.length ? [free.length && `Free now: ${names(free)}.`, held.length && `Still waiting for something else: ${held.map(([x, h]) => `${name(x)} (${h.join(', ')})`).join('; ')}.`].filter(Boolean).join(' ') : nobody()}`);
  }
  for (const n of plan.jobs) writeBack(plan, n);
  return { text: plan.lines.join(plan.eol), id: j.id, answer, said, problems: [] };
}
/** A card with its answer on it, before its steps (a new answer takes the old one's place, no answer takes it off). */
export function cardAnswered(text, answer) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = String(text).split(/\r?\n/).filter((l) => !/^- Answer:/i.test(l));
  const at = lines.findIndex((l) => /^- Steps:/i.test(l));
  if (answer) lines.splice(at < 0 ? lines.length : at, 0, `- Answer: ${flat(answer)}`);
  return lines.join(eol);
}

// ---------------------------------------------------------------- the check

/** The rings among the open jobs' Blocks, each once: [first, ..., first]. */
function rings(plan) {
  const open = new Map(plan.jobs.filter(isOpen).map((j) => [j.id, j]));
  const state = new Map(); const found = [];
  const walk = (id, path) => {
    state.set(id, 1);
    for (const b of waitsFor(open.get(id)).filter((x) => open.has(x))) {
      if (state.get(b) === 1) found.push([...path.slice(path.indexOf(b)), b].map((x) => open.get(x).id));
      else if (!state.has(b)) walk(b, [...path, b]);
    }
    state.set(id, 2);
  };
  for (const id of open.keys()) if (!state.has(id)) walk(id, [id]);
  return found;
}
/** What the page and the plan still miss → lines, [] when nothing. */
export function checkPage(text, cards, { today = aDay(), done = [] } = {}) {
  const plan = readPlan(text);
  const every = pageLines(plan, cards);
  const owner = plan.owner?.parts[0] || every[0]?.who || '';
  const lines = every.filter((l) => isMine(l, owner));
  const out = [];
  if (!lines.length && !wereAsked(plan, cards)) out.push('no line of the plan waits for its owner: the page is not made yet (list, then fill)');
  const open = lines.filter((l) => l.open);
  const work = plan.jobs.filter((j) => !every.some((l) => l.node === j));
  if (owner && every.length && !isPersonName(owner)) out.push(`the plan's Owner line says "${owner}", which the room reads as no person's name, so the lines are on nobody's list: ${NO_PERSON}, there and in each "(who: ...)"`);
  if (countryLine(plan) !== undefined && !countryOf(plan)) out.push(`the plan's line "Country, for prices and rules: ${countryLine(plan)}" names no country by its two letters, like GB or DE: write them there, or every price that is one country's is asked for again`);
  for (const id of new Set(plan.jobs.map((j) => low(j.id)))) {
    const same = plan.jobs.filter((j) => low(j.id) === id);
    if (same.length > 1 && (new Set(same.map((j) => j.id)).size < same.length || every.some((l) => same.includes(l.node)))) out.push(`the id ${same[0].id} stands on ${same.length} jobs, ${same.map((j) => `"${j.parts[0]}"`).join(' and ')}: give one of them another, there and in the Blocks that mean it`);
  }
  for (const j of work) if (isOpen(j) && cards.get(j.id)?.fields.need && !every.some((l) => low(l.id) === low(j.id))) out.push(`${j.id} "${j.parts[0]}" was a line of the page and is none now, so nobody is asked for it: its row needs "type wall" and, in "held:", "(who: ${owner})"`);
  const seen = new Map();
  for (const l of lines) {
    if (!l.card) { out.push(`line ${l.n}, "${l.title}", has no card: write aisle/missions/${l.id}.md`); continue; }
    for (const id of (l.card.fields.need || '').split(',').map((s) => s.trim()).filter(Boolean)) {
      if (seen.has(id)) out.push(`lines ${seen.get(id)} and ${l.n} ask for the same thing (${id})`); else seen.set(id, l.n);
    }
  }
  for (const l of every.filter((x) => x.open && mayBeOne(x.who, owner))) out.push(`line ${l.n}, "${l.title}", is for "${l.who}", and the plan's owner is "${owner}": if they are one person, write the same name in both, or the line stays off the page and off their list; if they are two, write both names whole`);
  // All of a line goes into the room as it stands: its row of the plan, the notes under it, and every row of its card.
  for (const l of every) for (const [where, row] of [...plan.lines.slice(l.node.i, endOf(plan, l.node)).map((r, k) => [`row ${l.node.i + k + 1} of aisle/PLAN.md`, r]), ...(l.card?.rows || []).map((r, k) => [`row ${k + 1} of aisle/missions/${l.id}.md`, r])]) {
    const bad = badText(row);
    if (bad) out.push(`line ${l.n}: ${where} ${bad}`);
  }
  for (const l of every) if (/^none\b/i.test(l.answer) && (!isClosed(l.node) || statusOf(l.node) === 'done')) out.push(`line ${l.n}, "${l.title}", is ${l.open ? 'open' : 'done'} in the plan and its card still says "I don't have that": run "answer ${l.n} ${l.open ? 'open' : "done --seen '<what you saw>'"}", which also brings back the jobs that were put aside for it`);
  const asked = open.filter((l) => standing(l, plan, today, done) !== 'later');
  for (const l of open) {
    if (/^later/i.test(l.answer) && !l.day && !waitsFor(l.node).length) out.push(`line ${l.n}, "${l.title}", was put off with neither a day nor a job it comes after, so it is asked again at once: write ${l.id}'s "waits: date <day>", or the job into its Blocks`);
    for (const w of waitWalls(l.node).filter((x) => !/^wall\s+\d+$/i.test(x))) out.push(`line ${l.n}, "${l.title}", waits for "${w}", which is no day and no job, so it is never asked: write "waits: date 2027-01-10", or the job into its Blocks`);
  }
  // A line changed by hand is counted again: nothing but this looks at it before the owner reads it.
  for (const l of asked.filter((x) => x.card)) {
    const f = l.card.fields;
    const words = printLine({ n: 1, title: l.title, minutes: l.minutes, act: l.act, open: '', why: f.why, wait: f.wait, cost: f.cost, recommend: l.recommend }).join(' ').trim().split(/\s+/).length;
    const room = roomOf((f.need || '').split(',').filter((s) => s.trim()).length);
    if (words > room) out.push(`line ${l.n}, "${l.title}", is ${words} words on the page, at most ${room}: say it shorter, and let the steps' hints hold the rest`);
    if (!l.minutes) out.push(`line ${l.n}, "${l.title}", says no time: write "about 10 minutes" into ${l.id}'s "held:"`);
    if (!l.act) out.push(`line ${l.n}, "${l.title}", says nothing to do: begin ${l.id}'s "held:" with it`);
    if (!ASK_OF[low(flat(f.urgency))]) out.push(`line ${l.n}: the urgency on its card is "${flat(f.urgency)}": now, next or later`);
    if ([...l.title].length > 64) out.push(`line ${l.n}: its title is ${[...l.title].length} characters, at most 64`);
    if (l.title !== l.node.parts[0]) out.push(`line ${l.n}: its title in the plan ("${l.node.parts[0]}") is not the one on its card ("${l.title}"): write the same in both`);
    if ([...l.act].length > 140) out.push(`line ${l.n}, "${l.title}": its act is ${[...l.act].length} characters, at most 140`);
    l.card.steps.forEach((s, i) => { if (pastesKey(s)) out.push(`line ${l.n}, "${l.title}": step ${i + 1} on its card pastes a key: say where it goes and "never into AIsle"`); });
    if (hasSum(f.cost || '') && !/https?:/.test(f.read || '') && !isGuess(f.cost) && !(f.guess || '').split(',').map((s) => s.trim()).includes('cost')) out.push(`line ${l.n}, "${l.title}": its card names a price and no page: write the page and the day you read it beside "Read:", or "(a guess)" beside the price`);
  }
  if (asked.length > MOST_LARGE) out.push(`the page has ${asked.length} lines, at most ${MOST_LARGE}`);
  if (work.length) {
    for (const l of asked) {
      const needed = plan.jobs.filter((j) => j !== l.node && !isClosed(j) && waitsFor(j).includes(l.id));
      const still = needed.filter((j) => !isOver(j));
      if (still.length && still.every(isAside)) out.push(`only what is on the shelf waits for line ${l.n}, "${l.title}" (${still.map((j) => `${j.id} "${j.parts[0]}"`).join(', ')}): ${still.some((j) => !isIdea(j)) ? `run "answer ${l.n} open", and it goes there too until they come back` : `put ${l.id} there too ("step shelf", and why in "parked:"), so nobody is asked for it now`}`);
      const over = needed.length && needed.every(isOver);
      if (over) out.push(`line ${l.n}, "${l.title}", is still asked for, and what waited for it is done (${needed.map((j) => `${j.id} "${j.parts[0]}"`).join(', ')}): if nobody needs it any more, run "answer ${l.n} none"; if a job does, write ${l.id} in its Blocks`);
      if (!needed.length) out.push(`no job waits for line ${l.n}, "${l.title}": write ${l.id} in the Blocks of the job that can't be done without it (${l.card?.fields.by || 'the first one'})`);
      // The tool's own guess at a day ("added" and two weeks) is no answer to "after what?"; a day somebody put there is.
      const guessed = !l.day || l.day === addDays(/\(added (\d{4}-\d{2}-\d{2})\)/.exec(field(l.node, 'held'))?.[1] || today, LIVE_DAYS);
      if (l.ask === 'live' && guessed && !l.answer && !waitsFor(l.node).length) out.push(`line ${l.n}, "${l.title}", is for going live and comes up on ${l.day || 'day one'}: write in its Blocks the job it comes after, such as the first whole version, and take the date off`);
    }
  } else if (asked.length) out.push('the plan has no other job yet: write them, each with the lines it needs in its Blocks, and run this again');
  const ids = new Set([...plan.jobs.map((j) => j.id), ...done]);
  for (const j of plan.jobs.filter(isOpen)) for (const b of waitsFor(j)) if (!ids.has(b)) out.push(`${j.id} "${j.parts[0]}" waits for ${b}, and the plan has no such job: name the right one`);
  const shelf = new Map(plan.jobs.filter(isAside).map((j) => [j.id, j]));
  // What an answer put there comes back by a word, now that somebody needs it, or who needs it goes there too: "none" once more for what is missing says that. No word brings a
  // line back that needs the missing thing itself, and none is offered beside such a one: they would be asked for a part of what can't be made.
  const shut = shutLines(plan, cards), lineOf = new Map(every.map((l) => [l.id, l])), whyThere = (b) => (isIdea(shelf.get(b)) ? [] : reasonsOf(shelf.get(b))), byWord = (b) => lineOf.has(b) && !isIdea(shelf.get(b)) && !whyThere(b).some((r) => r.why === NEEDS);
  for (const j of plan.jobs.filter(isOpen)) for (const b of waitsFor(j)) if (shelf.has(b)) {
    const roots = whyThere(b).filter((r) => r.why !== FOR), root = roots.map((r) => lineOf.get(r.id)).find(Boolean), gone = !root && roots.find((r) => done.includes(r.id)), open = byWord(b) && waitsFor(j).every((k) => shut.get(k) !== '' && (!shelf.has(k) || byWord(k)));
    // Who needs a line goes with it, and a line of the owner's when nothing else that it comes after is coming; a job that only comes after another goes on.
    const there = lineOf.has(j.id) ? readRow(j).own.every((k) => (shelf.has(k) ? !whyThere(k).length || whyThere(k).some((r) => r.why !== FOR) : shut.has(k) ? !shut.get(k) : plan.jobs.some((x) => x.id === k && isClosed(x)))) : lineOf.has(b);
    const ways = [open && `run "answer ${lineOf.get(b).n} open", and they are asked for it again`, `take ${b} out of its Blocks`, root ? `run "answer ${root.n} none --park" once more, and ${j.id} goes ${there ? `there too until line ${root.n} is there` : `on without ${b}`}` : !open && (gone ? `put the row of ${gone.id} back into the plan from aisle/PLAN-DONE.md, for "answer ${gone.id.replace(/^w/i, '')} none --park" once more` : `bring ${b} back`)].filter(Boolean);
    out.push(`${j.id} "${j.parts[0]}" waits for ${b} "${shelf.get(b).parts[0]}", which is on the shelf, so it can never start: ${ways.join(root || open ? '; or ' : ', or ')}`);
  }
  // A closed line holds nobody. Who names it plainly was written after the "no".
  for (const j of plan.jobs.filter(isOpen)) for (const b of waitsFor(j)) if (shut.has(b) && !lineOf.has(b)) out.push(`${j.id} "${j.parts[0]}" needs ${b}, which ${owner} has not got, and nothing holds it back: take ${b} out of its Blocks, or put the row of ${b} back into the plan from aisle/PLAN-DONE.md, for "answer ${b.replace(/^w/i, '')} none --park" once more`);
  for (const j of plan.jobs.filter(isOpen)) for (const b of waitsFor(j)) if (shut.has(b) && lineOf.has(b)) out.push(`${j.id} "${j.parts[0]}" needs line ${lineOf.get(b).n}, "${lineOf.get(b).title}", which ${lineOf.get(b).who} has not got, and nothing holds it back: run "answer ${lineOf.get(b).n} none ${shut.get(b) ? `--instead '${shut.get(b).replace(/'/g, '’')}'` : '--park'}" once more, and it ${shut.get(b) ? 'takes that way too' : 'goes on the shelf until line ' + lineOf.get(b).n + ' is there'}; or take ${b} out of its Blocks`);
  const go = canGoOn(plan, every, today, done);
  if (go.any && !go.goes && !every.some((l) => l.open && /^later/i.test(l.answer))) out.push(`nothing can start: ${go.first.slice(0, 3).map((j) => `${j.id} "${j.parts[0]}" waits for ${holdsOf(plan, j, today, done).join(', ')}`).join('; ') || 'each open job waits for another'}. Let the first job begin with a stand-in and put the line into the job that can't be finished without it, or ask for that one thing now, before the page`);
  for (const ring of rings(plan)) out.push(`${ring.join(' waits for ')}: they wait for each other, so none of them can ever start; take one wait off`);
  for (const j of work) {
    const says = `${blockWords(j)} ${field(j, 'held')}`;
    if (isOpen(j) && /\(who:\s*[^)]+\)/i.test(says) && !/\(who:\s*AI\b/i.test(says)) out.push(`${j.id} "${j.parts[0]}" waits for a person in its own words: give that step a line of the page ("own"), so it is asked once and early`);
  }
  for (const l of asked) {
    const day = /^(\d{4}-\d{2}-\d{2})/.exec(l.card?.fields.read || '')?.[1];
    if (day && daysFrom(day, today) > STALE_DAYS) out.push(`line ${l.n}, "${l.title}": its price and its wait were read on ${day}; read the page again before you quote them`);
  }
  return out;
}

// ---------------------------------------------------------------- the command

/**
 * The cards of the plan's jobs and of those that are done and went to its archive (`ids`, of aisle/PLAN-DONE.md), and the `strays`: the
 * ids of cards whose line is in neither, as when somebody put an older PLAN.md back. Their needs were asked nowhere, and their numbers are taken.
 */
function readCards(dir, plan, ids) {
  const at = join(dir, 'aisle', 'missions');
  const known = new Set([...plan.jobs.map((j) => j.id), ...ids]);
  const files = existsSync(at) ? readdirSync(at).map((f) => /^(w\d+)\.md$/i.exec(f)?.[1]).filter(Boolean) : [];
  return { cards: new Map([...known].map((id) => [id, join(at, `${id}.md`)]).filter(([, f]) => existsSync(f)).map(([id, f]) => [id, readCard(readFileSync(f, 'utf8'))])), strays: files.filter((id) => ![...known].some((k) => low(k) === low(id))) };
}
const strayLine = (ids) => `${ids.map((id) => `aisle/missions/${id}.md`).join(', ')}: ${ids.length === 1 ? 'a card whose line is' : 'cards whose lines are'} not in the plan any more. Put the ${ids.length === 1 ? 'line' : 'lines'} back, or move the ${ids.length === 1 ? 'card' : 'cards'} out of that folder`;

export function main(args, { out = console.log } = {}) {
  const [cmd, ...rest] = args;
  const no = (lines) => { for (const l of [].concat(lines)) out(l); return 1; };
  const takes = { list: ['--kind'], fill: ['--dir', '--picks', '--dry'], page: ['--dir'], answer: ['--dir', '--on', '--why', '--seen', '--instead', '--park', '--dry'], check: ['--dir'] }[cmd];
  if (!takes) return no('needs.mjs: list --kind <kind>, fill --dir <folder> --picks <file> [--dry], page --dir <folder>, answer --dir <folder> <number> later|none|done|open, check --dir <folder>');
  const opts = {}, bare = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) bare.push(a);
    else if (!takes.includes(a) && a !== '--today') return no(`Not done: "${cmd}" has no ${a}. It takes ${takes.join(', ')}.`);
    else if (['--dry', '--park'].includes(a)) opts[a] = true;
    else if (!rest[i + 1] || rest[i + 1].startsWith('--')) return no(`Not done: ${a} says nothing: ${a} '...'.`);
    else opts[a] = rest[++i];
  }
  const most = cmd === 'answer' ? 2 : 0;
  if (bare.length > most) return no(`Not done: ${bare.slice(most).map((x) => `"${x}"`).join(', ')} stands alone. Words of more than one go into quotes: --why 'too expensive'.`);
  const opt = (name) => String(opts[name] ?? '');
  const dry = Boolean(opts['--dry']);
  const today = opt('--today') || aDay();
  const data = readNeeds();
  if (cmd === 'list') {
    const kinds = opt('--kind').split(/[\s,]+/).filter(Boolean);
    const bad = kinds.filter((k) => !data.kinds[k]);
    if (!kinds.length || bad.length) return no([...bad.map((k) => `"${k}" is no kind of the list.`), 'Kinds:', ...Object.entries(data.kinds).map(([k, v]) => `  ${k}: ${v}`)]);
    out(listText(data, kinds, { today, self: process.argv[1] }));
    return 0;
  }
  const dir = resolve(opt('--dir') || '.');
  const planFile = join(dir, 'aisle', 'PLAN.md');
  if (!existsSync(planFile)) return no(`No aisle/PLAN.md in ${dir}: write aisle/GOAL.md and the goal tree first.`);
  const text = readFileSync(planFile, 'utf8');
  const plan = readPlan(text);
  const archive = join(dir, 'aisle', 'PLAN-DONE.md');
  const past = existsSync(archive) ? readFileSync(archive, 'utf8') : '';
  const used = past ? [...past.matchAll(/^\s*(?:[-*+]\s+)?Job\s+([^\s:|]+)\s*:/gim)].map((m) => m[1]) : [];
  const { cards, strays } = readCards(dir, plan, used), done = used;
  const cardFile = (id) => join(dir, 'aisle', 'missions', `${id}.md`);
  if (cmd === 'page') { out(pageText(text, cards, { data, today, done })); return 0; }
  if (cmd === 'check') {
    const found = [...checkPage(text, cards, { today, done }), ...(strays.length ? [strayLine(strays)] : [])];
    if (!found.length) { out('The page and the plan agree: each line has its card, a job that waits for it, and nothing is asked twice.'); return 0; }
    return no(found.map((f) => `- ${f}`));
  }
  if (cmd === 'answer') {
    const [ref, how] = bare;
    const r = answerPlan(text, cards, ref, how, { today, on: opt('--on'), why: opt('--why'), seen: opt('--seen'), instead: opt('--instead'), park: Boolean(opts['--park']), done, past });
    if (r.problems.length) return no(r.problems.map((p) => `Not written: ${p}.`));
    if (!dry) {
      writeFileSync(cardFile(r.id), cardAnswered(readFileSync(cardFile(r.id), 'utf8'), r.answer));
      writeFileSync(planFile, r.text);
    }
    out(`${dry ? 'DRY, nothing written. ' : ''}${r.said.join('\n')}`);
    return 0;
  }
  let picks;
  try { const words = wordsIn(opt('--picks')); if (words.includes('\ufffd')) throw new Error('some of its letters are lost, since it was not saved as UTF-8: save it again as UTF-8'); picks = JSON.parse(words); if (!picks || typeof picks !== 'object' || Array.isArray(picks)) throw new Error('it holds no { "owner": ..., "yes": ... }'); } catch (e) { return no(`The picks file ${opt('--picks') || '(none named: --picks <file>)'} can't be read as JSON: ${e.message}`); }
  let [goal, who] = ['', ''];
  try {
    const goalText = readFileSync(join(dir, 'aisle', 'GOAL.md'), 'utf8');
    goal = goalLineWhole(goalText).trim();
    who = /^[-*\s]*For:\s*(only me|people I know|anyone)\b/im.exec(goalText)?.[1].toLowerCase().replace('people i know', 'people I know') || '';
  } catch { /* said below */ }
  if (!goal) return no('No goal on the first line of aisle/GOAL.md: the goal comes first, then the goal tree, then this page.');
  const onPage = saidNeeds(plan, cards), said = new Map(onPage);
  for (const [k, v] of notAsked(plan)) if (!said.has(k) && ![].concat(picks.yes || []).some((y) => (y?.need ?? y) === k || [].concat(y?.with || []).includes(k))) said.set(k, v);
  const at = new Map([...cards].flatMap(([id, c]) => (c.fields.need || '').split(',').map((s) => [s.trim(), id])));
  const read = readPicks(picks, data, { today, said, onPage, at, home: countryOf(plan) });
  const owner = plan.owner?.parts[0] || inLine(read.owner);
  if (plan.owner && !isPersonName(owner)) read.problems.push(`the plan's Owner line says "${owner}", which the room reads as no person's name: ${NO_PERSON}`);
  const filled = read.problems.length ? null : fillPlan(text, { owner, goal: given(picks.goal), lines: read.lines, no: read.no, today, goalLine: goal, who, country: read.country, used: [...used, ...cards.keys(), ...strays] });
  const problems = [...read.problems, ...(filled?.problems || []), ...(filled?.ids || []).filter((id) => existsSync(cardFile(id))).map((id) => `aisle/missions/${id}.md is there already`)];
  if (problems.length) return no(['Nothing written. Change the picks and run it again:', ...problems.map((p) => `- ${p}`)]);
  const texts = new Map(filled.ids.map((id, i) => [id, cardText(id, read.lines[i])]));
  if (!dry) {
    mkdirSync(join(dir, 'aisle', 'missions'), { recursive: true });
    for (const [id, t] of texts) writeFileSync(cardFile(id), t, { flag: 'wx' });
    writeFileSync(planFile, filled.text);
  }
  out(`${dry ? 'DRY, nothing written. The page would be' : `Written: ${many(texts.size, 'line')} in aisle/PLAN.md and ${many(texts.size, 'card')} in aisle/missions/. Next: the other jobs, with these ids in their Blocks, then "check", then this page at the end of your one message`}:\n${strays.length ? `(${strayLine(strays)}.)\n` : ''}`);
  out(pageText(filled.text, new Map([...cards, ...[...texts].map(([id, t]) => [id, readCard(t)])]), { data, today, done }));
  if (dry) out(`\nAnd the cards, which the owner opens in the room and you read to them step by step. Does each step, "Who else" and "Done when" fit this owner? What you leave out of the picks is the list's own.\n\n${[...texts.values()].join('\n')}`);
  return 0;
}

/** A program's file by its real place: reached through a link (some keep ~/.claude as one), Node names the real place here and the link in argv. */
const realPlace = (f) => { try { const r = realpathSync.native(f); return process.platform === 'win32' ? r.toLowerCase() : r; } catch { return ''; } };
if (process.argv[1] && realPlace(resolve(process.argv[1])) === realPlace(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
