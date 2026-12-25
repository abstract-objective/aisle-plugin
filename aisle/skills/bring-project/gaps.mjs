// The gap check (D128 (b), job gc1): for each area of the company map, where it lives in a plan, or
// MISSING, or SCATTERED, with the job ids that say so. Pure: it reads a parsed plan (parsePlan's result)
// and the map, and does no I/O. Rules (research/gc1-gaps/00-plan.md, 02-plan-gaps.md's verdicts):
//   covered   one place holds the area: a Domain or Sub-domain whose title names it (the map's home words),
//             or, with no named home, all its jobs sit in one domain. Jobs elsewhere are outliers.
//   scattered jobs in two or more domains and no place names the area.
//   missing   no job names the area, or a part the area needs has no job (the covered parts are said).
//   partial   only jobs that touch the area (02's "for evidence only").
//   later     a LATER area whose only lines wait: parked jobs, or jobs that only touch it.
// An area AIsle itself gives every project (the map's `aisle`: the goal file, the plan, the walls) and that has no
// job lives there ("AIsle: aisle/GOAL.md"), so a new project's plan is not told it misses its own goal.
// A closed job never counts; parked and done jobs do, as in 02 (c9 and c6 parked, d16 done).
import { COMPANY_MAP, FIRST_JOBS, DEPT_NAMES } from './company-map.mjs';

export const VERDICTS = ['covered', 'scattered', 'missing', 'partial', 'later'];

const hits = (words, text) => (words || []).some((w) => w.test(String(text || '')));
// A job is read by its title; a parked or shelf idea also by its note, which holds the idea's research (02 read
// c6's "a merchant of record" there).
const shelved = (j) => Boolean(j.parked) || j.step === 'shelf';
const textOf = (j) => (shelved(j) ? [j.title, j.parked?.words, j.parked?.reason, j.waitNote] : [j.title]).filter(Boolean).join(' ');
const short = (title) => String(title || '').replace(/\s*\(.*$/, '').trim();

function placeOf(node) {
  let sub = null;
  for (let n = node.parent; n; n = n.parent) {
    if (n.kind === 'Sub-domain' && !sub) sub = n;
    if (n.kind === 'Domain') return { dom: n, sub };
  }
  return { dom: null, sub };
}

const under = (node, place) => {
  for (let n = node.parent; n; n = n.parent) if (n === place) return true;
  return false;
};

const pathOf = (place) => {
  if (!place) return '';
  if (place.kind === 'Domain') return short(place.title);
  const { dom } = placeOf(place);
  return dom ? `${short(dom.title)} → ${short(place.title)}` : short(place.title);
};

function judge(area, jobs, places, texts) {
  const homes = places.filter((p) => hits(area.home, p.title));
  const homed = new Map(homes.map((h) => [h, jobs.filter((j) => under(j, h))]));
  const named = jobs.filter((j) => hits(area.words, texts.get(j)));
  const parts = (area.parts || []).map((p) => ({ name: p.name, need: Boolean(p.need), jobs: jobs.filter((j) => hits(p.words, texts.get(j))) }));
  const found = new Set([...named, ...parts.flatMap((p) => p.jobs)]);
  for (const list of homed.values()) for (const j of list) found.add(j); // a home's jobs are the area's
  const touched = area.touch ? jobs.filter((j) => !found.has(j) && hits(area.touch, texts.get(j))) : [];
  const all = [...found];
  const ids = (list) => list.map((j) => j.id);
  const byDomain = new Map();
  for (const j of all) {
    const key = pathOf(placeOf(j).dom) || '(no domain)';
    byDomain.set(key, [...(byDomain.get(key) || []), j.id]);
  }
  const row = {
    id: area.id, name: area.name, dept: area.dept, when: area.when, first: area.first || '',
    verdict: '', lives: '', jobs: ids(all), touch: ids(touched),
    domains: [...byDomain].map(([place, list]) => ({ place, jobs: list })),
    parts: parts.map((p) => ({ name: p.name, need: p.need, jobs: ids(p.jobs) })),
    missingParts: parts.filter((p) => !p.jobs.length).map((p) => p.name),
  };
  const later = area.when === 'later';
  if (!all.length) {
    if (area.aisle && !touched.length) { row.verdict = 'covered'; row.lives = `AIsle: ${area.aisle}`; return row; }
    row.verdict = touched.length ? (later ? 'later' : 'partial') : 'missing';
    return row;
  }
  if (parts.some((p) => p.need && !p.jobs.length)) { row.verdict = 'missing'; return row; }
  if (later && all.every((j) => j.parked)) { row.verdict = 'later'; return row; }
  // The narrowest home that holds jobs: a Sub-domain before a Domain, then the one with the most jobs.
  const ranked = homes
    .map((h) => ({ h, n: homed.get(h).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => (a.h.kind === b.h.kind ? 0 : a.h.kind === 'Sub-domain' ? -1 : 1) || b.n - a.n);
  if (ranked.length) { row.verdict = 'covered'; row.lives = pathOf(ranked[0].h); return row; }
  if (byDomain.size === 1) { row.verdict = 'covered'; row.lives = [...byDomain.keys()][0]; return row; }
  row.verdict = 'scattered';
  return row;
}

// gapReport(plan, map): one row per area, in the map's order.
export function gapReport(plan, map = COMPANY_MAP) {
  const nodes = plan?.nodes || [];
  const jobs = nodes.filter((n) => n.kind === 'Job' && !n.closed);
  const places = nodes.filter((n) => n.kind === 'Domain' || n.kind === 'Sub-domain');
  const texts = new Map(jobs.map((j) => [j, textOf(j)]));
  return map.areas.map((area) => judge(area, jobs, places, texts));
}

// The areas a project needs now and has no job for: what read_plan, the plan page and bring-project name.
export const missingNow = (report) => report.filter((r) => r.verdict === 'missing' && r.when === 'now');

// ---- Ask well (branch ask-well): a goal's five lines, who a project is for, and a plan that is small.
//
// The five lines under a goal, in aisle/GOAL.md and in the fuller goal a room gets: `label` as the line begins, `says` what a goal
// leaves out without it, in plain words.
export const GOAL_FIVE = Object.freeze([
  { label: 'For', says: 'who it is for' },
  { label: 'Does', says: 'what it does' },
  { label: 'Works when', says: 'how one knows it works' },
  { label: 'Never', says: 'what must never happen' },
  { label: 'By', says: 'by when' },
]);
// A goal's text → { For, Does, 'Works when', Never, By }, '' for a line it does not have. A list mark and bold are let be.
export function goalFive(text) {
  const out = Object.fromEntries(GOAL_FIVE.map((g) => [g.label, '']));
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*+]\s+/, '').replace(/\*\*|__|`/g, '');
    const hit = GOAL_FIVE.find((g) => line.toLowerCase().startsWith(`${g.label.toLowerCase()}:`));
    if (hit && !out[hit.label]) out[hit.label] = line.slice(hit.label.length + 1).trim();
  }
  return out;
}
// What a goal's text leaves out of the five, in their order.
export const goalLacks = (text) => { const five = goalFive(text); return GOAL_FIVE.filter((g) => !five[g.label]); };

// Who a project is for, by the first words of the goal's For line, or of `for:` on the plan's Owner line: 'me', 'known', 'anyone', or
// '' when neither says it.
const whoOf = (words) => {
  const w = String(words ?? '').trim();
  return /^only me\b/i.test(w) ? 'me' : /^people I know\b/i.test(w) ? 'known' : /^anyone\b/i.test(w) ? 'anyone' : '';
};
export const goalWho = (text) => whoOf(goalFive(text).For);
export const planWho = (plan) => {
  const owner = (plan?.nodes || []).find((n) => n.kind === 'Owner');
  return whoOf((owner?.extra || []).map((x) => /^for\s*:\s*(.*)$/i.exec(x)?.[1]).find(Boolean));
};

// A small plan: at most SMALL_JOBS jobs, and its open ones each say their hours, which add up to SMALL_HOURS at most (a few days of
// AI work). A plan with a job that does not say its hours is not called small: nothing about it is guessed. In one for anyone the
// finished jobs count too, hours and all: few open jobs there can mean a thing that people use already (a project brought in, whose
// finished jobs say no hours), while a small wish stays small as its jobs get done. A step that only its owner can take (type wall:
// what needs-first writes, an account, a paper) is none of the plan's work, so asking for it early makes no small plan big.
export const SMALL_JOBS = 15;
export const SMALL_HOURS = 24;
export function smallPlan(plan, { who = planWho(plan) } = {}) {
  const jobs = (plan?.nodes || []).filter((n) => n.kind === 'Job' && n.type !== 'wall' && !n.closed && !shelved(n));
  const counted = who === 'anyone' ? jobs : jobs.filter((n) => n.status !== 'done');
  return jobs.length > 0 && jobs.length <= SMALL_JOBS && counted.every((n) => n.hours) && counted.reduce((sum, n) => sum + n.hours.hi, 0) <= SMALL_HOURS;
}

// The missing now-areas THIS project needs now. The map is a software company's, and most projects are none: a small plan, and a thing
// for its owner alone, need no area of it; one for people its owner knows needs only the ones below; one for anyone, and a plan that
// does not say who it is for, need them all.
export const KNOWN_NEEDS = Object.freeze(['P6', 'C1', 'L2']); // how to use it, a way to ask for help, who may see their data
export function neededNow(plan, { who = planWho(plan) } = {}) {
  if (smallPlan(plan, { who }) || who === 'me') return [];
  const missing = missingNow(gapReport(plan));
  return who === 'known' ? missing.filter((r) => KNOWN_NEEDS.includes(r.id)) : missing;
}

// The map in plain words for people: aisle/COMPANY-MAP.md is this text (a test holds the two equal).
export function mapText(map = COMPANY_MAP) {
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|');
  const out = [
    '# The company map',
    '',
    `The areas a software product company needs, each marked now or later (D128 (b), job gc1; version ${map.version}).`,
    'From `research/plan-gaps/01-company-map.md`; the data is `engine/aisle/company-map.mjs`, and this file is made',
    "from it (`mapText` in `engine/aisle/gaps.mjs`). The gap check reads a plan against it: each area lives in a place,",
    'is SCATTERED over several domains, or is MISSING. read_plan, the plan page and bring-project name the missing',
    'now-areas; bring-project offers the first job below for each, added only on the person\'s yes.',
  ];
  for (const dept of Object.keys(DEPT_NAMES)) {
    const areas = map.areas.filter((a) => a.dept === dept);
    if (!areas.length) continue;
    out.push('', `## ${DEPT_NAMES[dept]}`, '', '| id | Area | When | AIsle gives it | First job offered |', '|---|---|---|---|---|');
    for (const a of areas) {
      const j = FIRST_JOBS[a.id];
      out.push(`| ${a.id} | ${cell(a.name)} | ${a.when} | ${cell(a.aisle || '')} | ${j ? cell(`${j.title} (05's ${j.from})`) : ''} |`);
    }
  }
  return `${out.join('\n')}\n`;
}

// The line read_plan's head and the plan page carry (planReport's `gaps`): the missing areas this plan needs now, or ''.
export const planGaps = (plan) => gapLine(neededNow(plan));

export const GAP_LINE_MAX = 300;
export const GAP_HEAD = 'Missing for now (company map): ';
// One short line: "Missing for now (company map): docs, a support channel, a trust page."
export function gapLine(report, { max = GAP_LINE_MAX } = {}) {
  const names = missingNow(report).map((r) => r.name);
  if (!names.length) return '';
  const head = GAP_HEAD;
  let line = `${head}${names.join(', ')}.`;
  if (line.length <= max) return line;
  const kept = [];
  for (const n of names) {
    const more = names.length - kept.length - 1;
    const next = `${head}${[...kept, n].join(', ')} and ${more} more.`;
    if (next.length > max) break;
    kept.push(n);
  }
  return `${head}${kept.join(', ')} and ${names.length - kept.length} more.`;
}
