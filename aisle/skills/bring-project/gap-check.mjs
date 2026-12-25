#!/usr/bin/env node
// bring-project's gap check (D128 (b), job gc1): reads the project's aisle/PLAN.md, says which areas of the company
// map (company-map.mjs, 49 areas a software product company needs) it has no job for, and offers one first job for
// each area missing now. It prints only: it writes no file and posts nothing. A first job goes into the plan only
// when the person says yes: `--add P5,C1` prints the lines for the areas they said yes to, optional until kept.
//   node gap-check.mjs --dir <the project's folder>            the few their owner would miss first, in the owner's words
//   node gap-check.mjs --dir <the project's folder> --all      every missing now-area, each with its first job
//   node gap-check.mjs --dir <the project's folder> --add P5   the plan lines for those areas, to paste
// gaps.mjs and company-map.mjs are the AO engine's own files (engine/aisle/), copied here byte for byte (a test).
// First, the goal (D203, job gf2b): it reads aisle/GOAL.md too, and says an Owner line with no goal, a GOAL.md line 1
// over 200 characters, and an Owner goal that is not that line. A plan that has its goal adds no line. Job gf2d: also a
// plan with no Owner line, an Owner goal with no GOAL.md goal line, and a GOAL.md line 1 holding " | ".
// The goal tree (D223, job gt5c): a plan that has jobs and no goal tree is said in one line, at the report's end (the lines
// before the company map are only what post-plan.sh refuses, and it posts a plan with no tree); each Domain `--add` prints
// ends `| serves: G<n>`, for the goal it serves to go in place of G<n>.
// Small stays small (job aw1): a small plan, or a thing for its owner alone, is offered nothing, and gets one line for later;
// one for people its owner knows is offered only what they need. `--all` shows every missing one all the same, to whoever asks.
// It also says which of the goal's five lines GOAL.md leaves out.
import { readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gapReport, missingNow, neededNow, smallPlan, planWho, goalWho, goalLacks } from './gaps.mjs';
import { COMPANY_MAP, FIRST_JOBS, DEPT_NAMES } from './company-map.mjs';

// A node line, its list mark as parsePlan takes it (job gf2d): "-", "*" or "+", or "1." or "1)", then blanks.
const KIND = /^(\s*)(?:(?:[-*+]|\d+[.)])\s+)?(Owner|Overseer|Domain|Sub[- ]?domain|Job)\b\s*([^:|]*?)\s*:\s*(.*)$/i;
const KINDS = { owner: 'Owner', overseer: 'Overseer', domain: 'Domain', 'sub-domain': 'Sub-domain', 'sub domain': 'Sub-domain', subdomain: 'Sub-domain', job: 'Job' };

// The plan's tree as the gap check reads it: each line's kind, id, title, parent, and the fields that say a job is
// closed, parked, on the shelf, its owner's own step or done, its hours, and who the plan is for. engine/aisle/plan.mjs's parsePlan reads more;
// the test holds the two to the same verdicts on AO's plan.
export function readTree(text) {
  const nodes = [];
  const stack = [];
  for (const raw of String(text ?? '').replace(/^﻿/, '').split(/\r?\n/)) {
    const m = KIND.exec(raw);
    if (!m) continue;
    const kind = KINDS[m[2].toLowerCase()] || '';
    if (!kind) continue;
    const indent = m[1].replace(/\t/g, '  ').length;
    const [title, ...fields] = m[4].split(/\s+\|\s+/);
    const node = { kind, id: kind === 'Job' ? m[3].trim() : '', title: title.trim(), indent, parent: null, closed: null, parked: null, type: '', step: '', waitNote: '', goal: null, status: '', hours: null, extra: [] };
    for (const f of fields) {
      const gm = /^goal\s*:\s*(.*)$/i.exec(f.trim());
      if (gm) { node.goal = readGoal(gm[1]); continue; }
      const st = /^status\b\s*:?\s*(.*)$/i.exec(f.trim());
      if (st) { node.status = st[1].trim().toLowerCase(); continue; }
      const hm = /^hours\b\s*:?\s*(\d{1,4}(?:\.\d{1,2})?)(?:\s*(?:-|–|to)\s*(\d{1,4}(?:\.\d{1,2})?))?/i.exec(f.trim());
      if (hm) { node.hours = { lo: Number(hm[1]), hi: Number(hm[2] ?? hm[1]) }; continue; }
      if (/^for\s*:/i.test(f.trim())) { node.extra.push(f.trim()); continue; }
      const fm = /^(closed|parked|blocks|type|step)\b\s*:?\s*(.*)$/i.exec(f.trim());
      if (!fm) continue;
      const key = fm[1].toLowerCase();
      if (key === 'closed') node.closed = { text: fm[2] };
      else if (key === 'parked') node.parked = { words: fm[2], reason: '' };
      else if (key === 'blocks') node.waitNote = fm[2];
      else if (key === 'type') node.type = fm[2].trim().replace(/\.$/, '').toLowerCase();
      else node.step = fm[2].trim().toLowerCase();
    }
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    node.parent = stack.at(-1) || null;
    stack.push(node);
    nodes.push(node);
  }
  return { nodes };
}

// Who the project is for: aisle/GOAL.md's For line, else the plan's Owner line; '' when neither says it.
export const whoFor = (text, goal = null) => goalWho(goal) || planWho(readTree(text));
// The areas this plan needs now that 05-first-jobs.md gives a first job, each with that job. `goal`: aisle/GOAL.md's text.
export const offers = (text, goal = null) => withFirstJob(neededNow(readTree(text), { who: whoFor(text, goal) }));
function withFirstJob(rows) {
  return rows.filter((row) => FIRST_JOBS[row.id])
    .map((row) => ({ id: row.id, name: row.name, dept: row.dept, job: FIRST_JOBS[row.id], covered: row.parts.filter((p) => p.jobs.length).map((p) => p.name) }));
}
// The areas it needs now with no first job to offer: named only.
export const unoffered = (text, goal = null) => neededNow(readTree(text), { who: whoFor(text, goal) }).filter((row) => !FIRST_JOBS[row.id]).map((row) => ({ id: row.id, name: row.name }));

// The areas with a first job in the owner's words (job ft1): what to ask with, and what happens without it, the one that
// hurts most first. The map's own names ("vendors and costs register") are for who builds: an owner can't choose by them.
// What a shop or a club needs by its kind is not here.
export const OWNER_WORDS = Object.freeze({
  L2: ['What people agree to', "they can't see what they said yes to, or what you keep about them; in many countries the law asks for both"],
  C1: ['One place to ask for help', 'somebody it goes wrong for walks away, and you never hear why'],
  T1: ['Who holds which account', 'the day a phone is lost or somebody leaves, nobody can get back in, and it all stands still'],
  T2: ['What it costs you each month', 'a bill can grow, and you see it only when it is paid'],
  F1: ['The books and the tax', 'at the end of the year it is all pieced together from memory'],
  P5: ['The pages people find it by', 'somebody who hears of it has nowhere to look, and a page nobody looks after stays wrong'],
  M5: ['What could stop it all', 'the one computer, person or account it all hangs on is found out on the day it fails'],
  P6: ['A short how-to for new people', 'they get stuck at the first step, and give up or ask you'],
  P8: ['A page that says if it is working', "when it is down nobody knows if it is you or them, and each one writes to ask"],
  C4: ['What people report gets done', 'what somebody says is broken is read once and forgotten'],
  L3: ['Why they can trust it', "a careful person can't find out where their details are kept and who sees them, and does not start"],
  C2: ['Answers to what is asked twice', 'you answer the same question again and again'],
  P7: ['What changed, a line each time', 'something moves overnight, and people think it broke'],
});
// Shown at once: the question box holds four answers, and one of them is "None for now". No count of what is missing: it says
// nothing an owner can act on.
export const SHOWN = 3;
const rank = (o) => Object.keys(OWNER_WORDS).indexOf(o.id) + 1 || 99;
export const missedFirst = (list) => [...list].sort((a, b) => rank(a) - rank(b)).slice(0, SHOWN);

// The plan lines for the areas the person said yes to: one Domain per department, tagged with it (D76), a Sub-domain,
// and the jobs, optional until kept. Ids are cm1, cm2, … unused in the plan. → { lines, refused }. Any area with no job may be
// asked for, a small plan's too: the check does not offer it there, and the person's yes is what counts.
export function addLines(text, ids) {
  const want = [...new Set(String(ids ?? '').split(/[\s,]+/).map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const open = withFirstJob(missingNow(gapReport(readTree(text))));
  const picked = open.filter((o) => want.includes(o.id));
  const refused = want.filter((id) => !picked.some((o) => o.id === id));
  const tree = readTree(text);
  const used = new Set(tree.nodes.filter((n) => n.kind === 'Job').map((n) => n.id.toLowerCase()));
  const dom = tree.nodes.find((n) => n.kind === 'Domain');
  const pad = ' '.repeat(dom ? dom.indent : 4);
  let n = 0;
  const nextId = () => { do n++; while (used.has(`cm${n}`)); return `cm${n}`; };
  const lines = [];
  const notes = [];
  for (const dept of Object.keys(DEPT_NAMES)) {
    const here = picked.filter((o) => o.dept === dept);
    if (!here.length) continue;
    const title = `${DEPT_NAMES[dept]}, around the product (company map)`;
    const jobs = here.map((o) => `${pad}    Job ${nextId()}: ${o.job.title} | owner AI | agent none | status not started | priority optional | type ${o.job.type} | hours: ${o.job.hours} | Blocks: none | Done when: ${o.job.doneWhen}`);
    // A second yes later: the Domain an earlier one added is there already, so only its jobs go in, at its end.
    if (tree.nodes.some((n) => n.kind === 'Domain' && n.title === title)) notes.push({ under: `${title} → First jobs`, lines: jobs });
    else lines.push(`${pad}Domain: ${title} | dept ${dept} | ${SERVES_PLACEHOLDER}`, `${pad}  Sub-domain: First jobs`, ...jobs);
  }
  return { lines, refused, notes };
}

// The goal tree (D223): the goals above a plan's domains, in a ```goals fence at the top of aisle/PLAN.md. The engine's
// parseGoalTree (plan.mjs) reads a goal line only above the plan's first node line; its two patterns, copied (a test holds
// hasGoalTree to its verdict), since this file runs in other people's projects, where the engine is not.
const GOAL_LINE = /^([ \t]*)Goal[ \t]+(G\d{1,2})[ \t]*:[ \t]*(.*)$/i;
const GOAL_NODE_START = /^[ \t]*(?:[-*+][ \t]+)?(owner|overseer|domain|sub-domain|subdomain|sub domain|job)\b[^:|]*:/i;
// What a Domain line `--add` prints says for its goal: G<n> is for the person's AI to put the goal it serves in place of.
export const SERVES_PLACEHOLDER = 'serves: G<n>';
export function hasGoalTree(text) {
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    if (GOAL_NODE_START.test(raw)) return false;
    if (GOAL_LINE.test(raw)) return true;
  }
  return false;
}
// The report's goal-tree line: a plan that has jobs and no goal tree, in one line. A plan with no job yet needs none here.
export function treeNote(text, file = 'aisle/PLAN.md') {
  if (hasGoalTree(text) || !readTree(text).nodes.some((n) => n.kind === 'Job')) return [];
  return [`${file} has jobs and no goal tree: write the tree at its top first, in a \`\`\`goals fence (Goal G0: <aisle/GOAL.md line 1>, then its sub-goals, each with the domains that serve it), and give each Domain | serves: G<n>.`];
}

// The project's goal, every chat's first line (D203): aisle/GOAL.md line 1 at most this many characters. The engine's
// PROJECT_GOAL_MOST; a test holds the two equal once the engine has it.
export const PROJECT_GOAL_MOST = 200;
// readGoal's rule (engine/aisle/plan.mjs): a goal field's words, the quotes around them off.
export function readGoal(text) {
  const t = String(text ?? '').trim();
  const q = t.length >= 2 && '"“'.includes(t[0]) && '"”'.includes(t.at(-1));
  return (q ? t.slice(1, -1) : t).trim();
}
// GOAL.md → its goal line, whole: the engine's goalLine before its cut at 300 (a test holds the two to the same lines),
// so a line of 350 characters is said as 350. This file runs in other people's projects, where the engine is not.
export function goalLineWhole(text) {
  for (const raw of String(text ?? '').replace(/^﻿/, '').split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || /^(#|```|~~~|>|<!--|---)/.test(l)) continue;
    return l.replace(/^(?:[-*+]|\d+[.)])\s+/, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ');
  }
  return '';
}
// The report's goal lines, before the company map's. `goal` is aisle/GOAL.md's text, or null when there is none.
// Job gf2d: with an Owner goal, a line is said exactly when post-plan.sh would refuse the plan, and on the same fact.
export function goalNotes(text, goal, file = 'aisle/PLAN.md') {
  const owner = readTree(text).nodes.find((n) => n.kind === 'Owner');
  const whole = goal == null ? '' : goalLineWhole(goal);
  const chars = [...whole].length;
  const line = whole.trim();
  const out = [];
  // No Owner line at all: the engine's goalGaps' words.
  if (!owner) out.push('The plan has no Owner line, so no project goal; write Owner: <name> | goal: "<aisle/GOAL.md line 1>" as its first line.');
  else if (!owner.goal) out.push(`The Owner line of ${file} has no goal: write | goal: "<aisle/GOAL.md line 1>" on it, so every chat gets the project's goal first.`);
  if (chars > PROJECT_GOAL_MOST) out.push(`aisle/GOAL.md line 1, the project's goal, is ${chars.toLocaleString('en-US')} characters: it should be ${PROJECT_GOAL_MOST} at most, so every chat gets it whole.`);
  // " | " ends a field on a plan line (readTree's split, the engine's and post-plan.sh's), so no Owner goal can be a
  // line holding it: "word for word" could not be done.
  if (line.includes(' | ')) out.push(`aisle/GOAL.md line 1, the project's goal, holds " | ", which separates the fields of a plan line, so no Owner line can hold that goal whole: write it without the bar (a comma in its place), on GOAL.md line 1 and as the Owner line's goal in ${file}, word for word.`);
  else if (owner?.goal && !line) out.push(`The Owner line of ${file} has a goal, and aisle/GOAL.md ${goal ? 'has no goal line' : 'is missing or empty'}: write the project's goal on its first line, in the same words, so every chat gets it first.`);
  else if (owner?.goal && owner.goal !== line) out.push(`The Owner line's goal in ${file} is not aisle/GOAL.md line 1, the project's goal: write it as that line, word for word.`);
  return out;
}

// The report's line on the goal's five lines: which of them aisle/GOAL.md leaves out. None for a plan with no GOAL.md (goalNotes says that).
const andList = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
export function fiveNote(goal) {
  const lacks = goal != null && goalLineWhole(goal) ? goalLacks(goal) : [];
  if (!lacks.length) return [];
  return [`aisle/GOAL.md does not say ${andList(lacks.map((g) => g.says))}: write ${andList(lacks.map((g) => `${g.label}:`))} under its first line, from your user's answers, or your own pick, said as yours.`];
}

// What the user hears of the areas a plan does not need now: one line, with no number of areas and no hours.
export const LATER = 'For later, when more people use it: a page on how to use it, a way to ask for help, and who may see their data.';
// A small thing that others use has their data from its first day, so that is not said to be for later.
export const LATER_OPEN = 'For later, when more people use it: a page on how to use it, and a way to ask for help.';
export const LATER_ANYONE = 'For later, if anyone may come to use it: a website, a line on what changed in each version, and a page on how their data is kept.';

export function report(text, { file = 'aisle/PLAN.md', self = 'gap-check.mjs', dir = '.', goal = null, all = false } = {}) {
  const every = missingNow(gapReport(readTree(text)));
  const missing = all ? withFirstJob(every) : offers(text, goal);
  const list = all ? missing : missedFirst(missing);
  const rest = all ? every.filter((row) => !FIRST_JOBS[row.id]) : unoffered(text, goal);
  const first = goalNotes(text, goal, file);
  const tree = [...fiveNote(goal), ...treeNote(text, file)];
  const who = whoFor(text, goal);
  const small = smallPlan(readTree(text), { who });
  const head = `The company map (${COMPANY_MAP.areas.length} areas a software product company needs) against ${file}:`;
  if (!all && (small || who === 'me') && every.length) {
    return [...first, `${head} this project needs none of them now, ${small ? 'as its plan is small' : 'as it is for its owner alone'}. Add nothing and ask nothing about it. Tell your user this one line, with no number of areas and no hours:`, `  ${who === 'me' ? LATER : LATER_OPEN}`, ...tree].join('\n');
  }
  const later = !all && who === 'known' ? [`The rest waits. Tell your user this one line about it: ${LATER_ANYONE}`] : [];
  const also = (all || !missing.length) && rest.length ? [`Also with no job, and no first job to offer: ${rest.map((r) => `${r.id} ${r.name}`).join(', ')}.`] : [];
  if (!list.length) return [...first, `${head} every area this project needs now that has a first job to offer has a job. Nothing to offer.`, ...also, ...later, ...tree].join('\n');
  return [
    ...first,
    all ? `${head} ${list.length === 1 ? '1 area' : `${list.length} areas`}${small || who === 'me' ? '' : ' this project needs now'} ${list.length === 1 ? 'has' : 'have'} no job.`
      : `${head} what has no job yet and your user would miss first, in words to ask them with.`,
    ...list.map((o) => {
      const [ask, without] = OWNER_WORDS[o.id] ?? [o.name, 'nobody looks after it'];
      return `- ${o.id} "${ask}". Without it, ${without}. (${o.name}, ${DEPT_NAMES[o.dept]}${o.covered.length ? `, though ${o.covered.join(' and ')} has a job` : ''}: first job "${o.job.title}", ${o.job.hours} ${o.job.hours === '1' ? 'hour' : 'hours'}, optional until kept.)`;
    }),
    ...(list.length < missing.length ? ['Say too that there is more: the same command with --all shows it, when your user asks.'] : []),
    ...also,
    'None is added without a yes. Ask your user once which to add; then print their lines with',
    `  node "${self}" --dir "${dir}" --add ${list.map((o) => o.id).join(',')}`,
    'with only the ids they said yes to, and paste the lines into aisle/PLAN.md where its # lines say.',
    ...later,
    ...tree,
  ].join('\n');
}

// Started as the program, not imported: by the real path, in any case (hooks/sleep.mjs says why).
const realPath = (p) => { let r; try { r = realpathSync(p); } catch { r = resolve(p); } return process.platform === 'win32' ? r.toLowerCase() : r; };
const isMain = Boolean(process.argv[1]) && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url));
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] ?? '' : null; };
  const dir = opt('--dir') ?? '.';
  let text;
  try { text = readFileSync(join(dir, 'aisle', 'PLAN.md'), 'utf8'); } catch {
    console.log(`No aisle/PLAN.md in ${dir}: write the plan first, then run the check.`);
    process.exit(1);
  }
  let goal = null;
  try { goal = readFileSync(join(dir, 'aisle', 'GOAL.md'), 'utf8'); } catch { /* no GOAL.md: its line is not checked */ }
  const add = opt('--add');
  if (add !== null) {
    const { lines, refused, notes } = addLines(text, add);
    for (const id of refused) console.log(`# ${id}: not an area this plan misses now with a first job to offer; nothing added for it.`);
    if (lines.length) {
      const goals = hasGoalTree(text) ? 'On each Domain line, put the goal it serves best from the goal tree' : 'Write the goal tree first, in a ```goals fence at the top; then on each Domain line put the goal it serves best';
      console.log(`# At the end of the tree:\n${lines.join('\n')}\n# ${goals} in place of G<n>, and list the Domain under that goal's \`domains:\` in the goals fence.`);
    }
    for (const n of notes) console.log(`# At the end of the existing "${n.under}":\n${n.lines.join('\n')}`);
  } else if (args.includes('--json')) console.log(JSON.stringify(offers(text, goal), null, 2));
  else console.log(report(text, { self: process.argv[1], dir, goal, all: args.includes('--all') }));
}
