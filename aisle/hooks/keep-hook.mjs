// D126's keep rule, wired (job kg4): the one file the keep's command hooks in hooks.json run, as a process of its own, so
// the hooks module (index.mjs) never loads it and nothing here can stop the self-update loading. Three events:
//   UserPromptSubmit                 a signed record of each prompt (its id, its hash, whether it sets a limit; never its
//                                    text), gate.mjs promptRecord(), so the Stop can tell the person's own word (D126 (3c));
//   PostToolUse on read_chat         a signed record of the newest [your user] line's limit, keep.mjs roomLimitRecord();
//   Stop                             keep.mjs findGoal(), then gate.mjs keepStop() on what this file reads: the proof, git,
//                                    the transcript, the records, and GATE.md lines 25 to 28 from the keeper's clone.
// Job kg15 added the chat that stands still (keep.mjs section 7): a stop the keep rule lets through is written down when a
// job of the plan is ready, or, at a clear yes of its person, held to name that job (stillAnswer); and a prompt in another
// chat of the project tells of a chat that has stood still so for half an hour (tellStill). In settings.txt `go on: tell`
// turns off the holding, `go on: off` both.
// It acts only in an AIsle project with a written goal (aisle/GOAL.md line 1, D203, and aisle/PLAN.md, where a job's
// checks live), only where the plugin's own data says `keep: on` (design 3a), and holds only a chat whose known goal
// (D126 (1)) is a job it can prove. Anything else holds nothing, and prints nothing but kg15's word of a chat that stands
// still. hooks.json's shell line checks the switch and aisle/GOAL.md before node starts,
// so on a computer without `keep: on` node never runs.
//
// What it writes, all in the plugin's data folder (`.aisle-keep/`, outside every worktree, D126's privacy line):
// records/<session>.jsonl, room/<session>.json, holds/<job>.json (keepStop's record, per job, so the 40-per-job cap spans
// sessions) and keep-log.jsonl (each Stop's case and counts, no text). The proof key is made here, as tools/oversee.mjs
// makes it (32 random bytes, created with "wx"), the first time a prompt needs signing. For kg15: still/<session>.json (a
// chat's wakes, and since when it stands still), given/<project>-<job>.json (a job named to one chat is named to no other
// for two hours) and merges/<project>.json (which chat merges there), and a line in keep-log.jsonl for each wake and each
// chat told of: ids, times and the folder, never a word of a chat.
//
// A usage or token limit is never a reason this file holds a chat or lets it go (Ofir, #1607): Claude Code ends a turn
// that hits one with StopFailure, which no keep hook runs on, and the reason a hold gives names the next check only.
// Fail-open: anything it cannot read or do ends the hook with exit 0 and no answer, so a bug never traps a chat.

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, renameSync, readdirSync, realpathSync, unlinkSync, statSync, existsSync } from 'node:fs';
import { join, resolve, dirname, basename, isAbsolute } from 'node:path';
import { homedir, hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { keepStop, promptRecord, verifyRecord, readJsonl, transcriptUsage, transcriptFilesOf, dirtyOf, parseGate, keepLimitsOf, KEEP_LINES, personLimit, typedOrigins, waitingOn, usageWall, cut, PROOF_FILE, GATE_FILE } from './gate.mjs';
import { findGoal, projectRoot, roomLimitRecord, typedPrompts, ownPosts, keepSwitch, insideFolder, isClaudeSettings, jobFileId, planJobs, KEEP_DIR, SETTINGS_FILE, JOB_FILE, PLAN_FILE } from './keep.mjs';
import { STILL, STILL_DIR, GIVEN_DIR, MERGES_DIR, goOnSwitch, oddGoOn, oddWords, readyJobs, pastJobs, openStageOf, ownersOf, chatState, wholeTalk, helperRefused, stillStop, wakeWords, sayWords, restWords, TYPE_THIS, toTell, mayBeTyped, sentByProgram } from './keep.mjs';

/** The events the keep's hooks run on; any other, this file leaves alone. */
export const KEEP_HOOK_EVENTS = Object.freeze(['UserPromptSubmit', 'PostToolUse', 'Stop']);
/** The goal kinds held today: a plan job, whose checks tools/oversee.mjs proves. A typed Goal: and a queue are found and logged, not held. */
export const HELD_KINDS = Object.freeze(['job']);
/** The project's goal, its one written home (D203). */
export const GOAL_FILE = 'aisle/GOAL.md';

const KEY_FILE = 'proof.key';
const KEY_BYTES = 32;
const safe = (s) => String(s ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
const readText = (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } };
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
/** A chat's record → { rec, torn }: torn, a file is there and can't be read as one, so nobody knows what it held. */
const readRecord = (p) => { const rec = readJson(p), whole = rec && typeof rec === 'object' && !Array.isArray(rec); return { rec: whole ? rec : null, torn: !whole && existsSync(p) }; };
const io = { text: async (p) => readText(p) };
const iso = (ms) => new Date(ms).toISOString();
const pad = (n) => String(n).padStart(2, '0');
const localNow = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** The plugin's data folder, in the order hooks.json's shell line reads it: AISLE_KEEP_DATA, CLAUDE_PLUGIN_DATA, ~/.aisle-plugin. */
export function dataFolder(env = process.env, home = homedir()) {
  return resolve(env.AISLE_KEEP_DATA || env.CLAUDE_PLUGIN_DATA || join(home, '.aisle-plugin'));
}

/** aisle/GOAL.md line 1 of a project, trimmed, or '' when there is none. */
export function goalLine(root) {
  const text = root ? readText(join(root, GOAL_FILE)) : null;
  return text == null ? '' : String(text).replace(/^﻿/, '').split(/\r?\n/)[0].trim();
}

/** The proof key's bytes, or null: none yet, or not 32 bytes (proof-format.md section 2: a damaged key is refused, never replaced). */
function readKey(data) {
  try { const k = readFileSync(join(data, KEEP_DIR, KEY_FILE)); return k.length === KEY_BYTES ? k : null; } catch { return null; }
}

/** The key, made the first time a prompt needs signing, as tools/oversee.mjs makes it: 32 random bytes, "wx", so two makers end with one. */
function ensureKey(data) {
  const have = readKey(data);
  if (have) return have;
  const dir = join(data, KEEP_DIR);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { writeFileSync(join(dir, KEY_FILE), randomBytes(KEY_BYTES), { flag: 'wx', mode: 0o600 }); } catch { /* another maker won the race, or a damaged key stays refused */ }
  return readKey(data);
}

function writeAtomic(p, text) {
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  const t = `${p}.${process.pid}.tmp`;
  writeFileSync(t, text, { mode: 0o600 });
  renameSync(t, p);
}

/** The .git folder every worktree of a project shares (a worktree's .git file names it), or null when that can't be read. */
function commonGit(root) {
  const pointer = readText(join(root, '.git'));
  if (pointer == null) return join(root, '.git');
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(pointer);
  if (!m) return null;
  const gitdir = isAbsolute(m[1]) ? m[1] : resolve(root, m[1]);
  const commonText = readText(join(gitdir, 'commondir'));
  return commonText == null ? null : resolve(gitdir, commonText.trim());
}

/** GATE.md as the keeper wrote it: the main clone's (the worktree's .git file names it), else the project's own when it is that clone. */
export function keeperGateText(root) {
  try {
    const common = commonGit(root);
    return common && basename(common) === '.git' ? readText(join(dirname(common), GATE_FILE)) : null;
  } catch {
    return null;
  }
}

/** Tokens of the chat and its subagents (kg1 fact 7): { total, window }, window being the last `windowMinutes`. */
function chatTokens(transcriptPath, mainText, now, windowMinutes) {
  const sinceMs = now - windowMinutes * 60000;
  const sum = transcriptUsage(mainText, { sinceMs });
  const { subagents } = transcriptFilesOf(transcriptPath);
  let files = [];
  try { files = readdirSync(subagents).filter((f) => /\.jsonl$/i.test(f)); } catch { /* none */ }
  for (const f of files) {
    const u = transcriptUsage(readText(join(subagents, f)) ?? '', { sinceMs });
    sum.total += u.total;
    sum.window += u.window;
  }
  return sum;
}

function git(root, args, timeout = 15000) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout, maxBuffer: 1 << 26, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.error?.code === 'ETIMEDOUT') gitGaveUp = true;
  return r.status === 0 ? String(r.stdout ?? '') : null;
}
/** Whether a git of this event was given up for its time: what it would have said is not known then. */
let gitGaveUp = false;

/** A headless run (claude -p) by the transcript's own entrypoint: the reason then says "Wall:" in place of "Need:". */
const headlessOf = (lines) => { for (let i = lines.length - 1; i >= 0; i--) { const e = lines[i]?.entrypoint; if (e) return /^sdk/i.test(String(e)); } return false; };

// ---- A chat that stands still while a job is ready (job kg15; the rules are keep.mjs section 7) ---------------------

/** Each of this part's git reads is given up after this: a prompt's hook has 10 seconds for three of them. */
const GIT_MS = 3000;

/**
 * A project's name in the data: a hash of its goal's first line and of the .git folder its worktrees share, so every chat of
 * it has the same, and a project that began as a copy of another's folder has its own.
 */
function projectId(root) {
  return hashed(`${placeOf(root)}\n${(readText(join(root, 'aisle', 'GOAL.md')) ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)[0].trim()}`);
}
/** Where its history comes from: the origin, or the folder of its .git. */
function placeOf(root) {
  const g = resolve(commonGit(root) ?? root);
  // Two clones of one origin on a computer are one project: a job goes to one chat of both.
  const url = /^\s*\[remote "origin"\][^[]*?^\s*url\s*=\s*(\S.*?)\s*$/m.exec(readText(join(g, 'config')) ?? '')?.[1] ?? '';
  const from = url === '' ? g : /^(?:\.{1,2}[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(url) ? resolve(dirname(g), url) : url.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]*@/, '').replace(/^([^/:]+):(?!\d+\/)/, '$1/');
  return from.replace(/\.git$/, '').replace(/[\\/]+$/, '');
}
const hashed = (name) => createHash('sha256').update(process.platform === 'win32' ? name.toLowerCase() : name).digest('hex').slice(0, 16);
/** The names older versions gave it: who merges in it is noted under one of them until they merge again. */
const olderIds = (root) => [hashed(placeOf(root)), hashed(resolve(commonGit(root) ?? root))];
/** → (folder) => whether it lies in this project, by the plan that stands in it or above it. */
function inProject(project) {
  const seen = new Map();
  return (folder) => {
    if (!seen.has(folder)) {
      let at = resolve(process.platform === 'win32' ? folder.replace(/^\/([a-z])(?=\/|$)/i, '$1:') : folder);
      while (!existsSync(join(at, PLAN_FILE)) && dirname(at) !== at) at = dirname(at);
      seen.set(folder, projectId(at) === project);
    }
    return seen.get(folder);
  };
}

/**
 * The ready jobs of a folder's plan, less what this computer knows to be taken or over: a noted take, a young branch of its
 * name, and what the main branch's plan shows done or in somebody's hands (a worktree's plan is as old as its base; the
 * copy read is the one last fetched).
 */
function readyIn(root, planText, { keep, now, own = [], known = {}, begun = true }) {
  const list = readyJobs(planText, { now, own, begun, stage: openStageOf(readText(join(root, 'aisle', 'STAGE.md'))), archive: () => readText(join(root, 'aisle', 'PLAN-DONE.md')) ?? '' });
  if (!list.length) return list;
  // `known`: the same for every folder of a project, so a caller that asks for several reads it once.
  known.taken ??= takenHere(root, { keep, now });
  known.past ??= mainPast(root);
  // To send a chat on (`begun` false) what git did not say in time is a doubt: only a job the chat holds is sure then.
  return list.filter((id) => own.includes(id) || (!(gitGaveUp && !begun) && !known.taken.has(id.toLowerCase()) && !known.past.has(id)));
}
/** The jobs noted as taken on this computer, and those a young branch is named for, in small letters. */
function takenHere(root, { keep, now }) {
  const taken = new Set();
  const notes = readJson(join(keep, 'claims.json'))?.claims;
  for (const c of Array.isArray(notes) ? notes : []) if (c && !c.back && Math.abs(now - Date.parse(c.at)) < STILL.givenHours * 3600e3) taken.add(String(c.job).toLowerCase());
  const refs = git(root, ['--no-optional-locks', 'for-each-ref', '--format=%(committerdate:unix) %(refname)', 'refs/heads', 'refs/remotes'], GIT_MS) ?? '';
  for (const line of refs.split('\n')) {
    const m = /^(\d+) refs\/(?:heads|remotes\/[^/]+)\/(.+?)\r?$/.exec(line);
    if (!m || now - Number(m[1]) * 1000 >= STILL.branchDays * 86400e3) continue;
    const parts = m[2].toLowerCase().split('-');
    for (let i = 1; i <= parts.length; i++) taken.add(parts.slice(0, i).join('-'));
  }
  return taken;
}
/** The jobs the last fetched main branch's plan shows over or in somebody's hands. */
function mainPast(root) {
  const main = /^\S+/m.exec(git(root, ['--no-optional-locks', 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/master', 'refs/remotes/origin/main'], GIT_MS) ?? '')?.[0];
  return main ? pastJobs(git(root, ['--no-optional-locks', 'show', `${main}:${PLAN_FILE}`], GIT_MS) ?? '') : new Set();
}

const givenPath = (keep, project, id) => join(keep, GIVEN_DIR, `${project}-${safe(id)}.json`);
/** Whether a note names its job to a chat other than `session`, and still counts. */
function givenAway(keep, path, session, now) {
  const note = readJson(path);
  if (note?.session === session) return false;
  let at = Number(note?.at);
  if (!Number.isFinite(at)) { try { at = statSync(path).mtimeMs; } catch { return false; } }
  if (Math.abs(now - at) < STILL.givenHours * 3600e3) return true;
  // Its chat may still be at it: a note is fresh while that chat is in its turn.
  const busy = note?.session ? Number(readJson(join(keep, STILL_DIR, `${safe(note.session)}.json`))?.busy) : 0;
  return busy > 0 && Math.abs(now - busy) < STILL.turnHours * 3600e3;
}
/**
 * Names a job to this chat → whether it has it: the note is made with "wx", so of two chats that stop at one moment one
 * gets the job, and a note STILL.givenHours old is moved aside first, which again only one of them can do.
 */
function giveJob(keep, project, id, session, now) {
  const p = givenPath(keep, project, id), fresh = (path) => givenAway(keep, path, session, now);
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(p, JSON.stringify({ session, at: now }), { flag: 'wx', mode: 0o600 }); return true; } catch (e) { if (e?.code !== 'EEXIST') return false; }
    if (fresh(p)) return false;
    const aside = `${p}.${process.pid}.old`;
    try {
      renameSync(p, aside);
      if (fresh(aside)) { renameSync(aside, p); return false; }
      unlinkSync(aside);
    } catch { return false; }
  }
  return false;
}

/** The chats told of to a prompt that was a program's (a timer's, a script's) were told of to no person: they may be again. */
function untell(keep, tells, lines) {
  if (!Array.isArray(tells?.of) || !sentByProgram(lines, tells.prompt)) return;
  for (const f of tells.of) {
    const p = join(keep, STILL_DIR, basename(String(f))), rec = readJson(p);
    if (rec?.told?.person === true) writeAtomic(p, JSON.stringify({ ...rec, told: { ...rec.told, person: false } }));
  }
}
/** Whether a prompt this hook saw after the order has no line in the talk: it may be the person's newer word. */
function unseenPrompt(records, lines, chat) {
  const from = records.findLastIndex((r) => String(r.promptId) === chat.yesId), late = records.filter((r, i) => (chat.yesId && from >= 0 ? i > from : Date.parse(r.at) > chat.yesAt + 60e3));
  if (!late.length) return false;
  const { turns, queued } = typedOrigins(lines), there = new Set(lines.map((e) => String(e?.promptId ?? '')));
  return late.some((r) => !turns.has(r.promptId) && !there.has(String(r.promptId)) && !queued.has(r.hash));
}
/** Whether the person refused a step of one of this chat's helpers, or wrote to one, since `since`: helpers have records of their own. */
function helpersRefused(transcriptPath, since) {
  const dir = transcriptFilesOf(transcriptPath).subagents;
  let files = [];
  try { files = readdirSync(dir, { recursive: true }).map(String).filter((f) => /(?:^|[\\/])agent-[^\\/]*\.jsonl$/i.test(f)); } catch { return false; }
  return files.some((f) => {
    try { if (statSync(join(dir, f)).mtimeMs < since - 60e3) return false; } catch { return false; }
    const record = readText(join(dir, f));
    return record === null || helperRefused(record, since);
  });
}
/** A stop the keep rule let through → what to print: a held stop with the next ready job, one line, or ''. */
function stillAnswer({ event, root, keep, session, lines, text = '', kept = '', goal = '', tell = false, records, room, key, env, now, log }) {
  const planText = readText(join(root, PLAN_FILE));
  if (planText == null || planText.length > STILL.planMost) return '';
  const plan = planJobs(planText);
  const project = projectId(root), recPath = join(keep, STILL_DIR, `${safe(session)}.json`), had = readRecord(recPath), old = had.rec;
  // An order counts in the project it was given in, by its line's folder or by the record's; and past a record that could not
  // be read (`blind`: when), which may have held how often the chat was sent on, only one given since.
  const read = (talk) => chatState(talk, { plan, jobFile: jobFileId(readText(join(root, JOB_FILE)) ?? ''), owners: ownersOf(planText), usage: usageWall, here: inProject(project) });
  let chat = read(lines);
  if (chat.yes && text.split('\n').filter((l) => l.trim()).length !== lines.length) chat = read(wholeTalk(text));
  if (chat.yes && (unseenPrompt(records, lines, chat) || helpersRefused(event.transcript_path, chat.yesAt))) chat.yes = false;
  if (old?.root && old.word === chat.word?.id && old.project !== project && projectId(old.root) !== project) chat.yes = false;
  const blind = had.torn ? now : Number(old?.blind) || 0;
  if (blind && !(chat.yesAt > blind)) chat.yes = false;
  if (old?.tells) { untell(keep, old.tells, lines); delete old.tells; }
  if (chat.merged) {
    const p = join(keep, MERGES_DIR, `${project}.json`), last = readJson(p);
    if (!(Number(last?.at) >= chat.merged && last.at <= now)) writeAtomic(p, JSON.stringify({ session, at: chat.merged }));
  }
  const known = {};
  gitGaveUp = false;
  const r = stillStop({
    chat, plan, event, kept, goal, tell, rec: old, torn: had.torn, prompted: !old || old.prompted === true, now, usage: usageWall, owners: ownersOf(planText),
    timer: waitingOn({ event, localNow: localNow(new Date(now)) })?.on === 'cron',
    limit: personLimit({ records, transcript: lines, room, key }).from,
    ready: (own, begun) => readyIn(root, planText, { keep, now, own, begun, known }),
    given: (id) => givenAway(keep, givenPath(keep, project, id), '', now),
    give: (id) => giveJob(keep, project, id, session, now),
  });
  // The chat that rests says why at its own screen, once for each time its person typed the order (`said`: at which line of
  // theirs it last did, '' or true: before any). It is written down before a word is said: a wake that can't be counted is not given.
  const says = r.act === 'quiet' && r.job !== '' && (old?.said === undefined || (chat.typed !== '' && old.said !== chat.typed));
  if (old || r.note || r.act !== 'quiet') {
    // A held stop goes on as a turn: `busy` until its next stop, so a chat whose program closes in it is told of too.
    const goes = r.act === 'wake', blip = !old?.busy || now - old.busy < STILL.turnMinutes * 60e3;
    const on = r.note && !goes && old?.note === true && old.word === chat.word?.id && old.mark === chat.mark && old.since <= now && blip;
    writeAtomic(recPath, JSON.stringify({ v: 1, ...(old ?? {}), ...(r.rec ?? {}), session, project, root, blind: blind || undefined, note: r.note || goes, why: r.why, since: on ? old.since : now, told: on ? old.told ?? {} : {}, busy: goes ? now : 0, prompted: false, said: says || r.act === 'say' ? chat.typed : old?.said, at: now }));
  }
  if (r.act !== 'quiet') log({ session: cut(session, 40), case: 'still', act: r.act, job: cut(r.job, 40), wakes: r.rec.wakes });
  const machine = chat.machine || String(env.AISLE_MACHINE || hostname()).toLowerCase();
  if (r.act === 'wake') return JSON.stringify({ decision: 'block', reason: wakeWords({ job: r.job, machine, agent: `${machine}-${safe(session).slice(0, 4)}`, room: chat.room, held: r.held, sends: chat.merged > 0, last: r.rec.wakes >= STILL.wakes }) });
  return r.act === 'say' ? JSON.stringify({ systemMessage: sayWords({ job: r.job }) }) : says ? JSON.stringify({ systemMessage: restWords({ job: r.job, why: r.why }) }) : '';
}

/** A prompt → the line on a word of the settings that is not known, once for each such word, or ''. */
function tellOdd({ keep, odd, prompt }) {
  const p = join(keep, 'go-on.json');
  if (!mayBeTyped(prompt) || readJson(p)?.said === odd) return '';
  writeAtomic(p, JSON.stringify({ said: odd }));
  const text = oddWords(odd);
  return JSON.stringify({ systemMessage: text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `${text} Say so to your person in one line with your answer.` } });
}

/** A prompt → the line that tells this chat and its person of the project's chats that stand still, or ''. */
function tellStill({ event, root, keep, session, now, log }) {
  const dir = join(keep, STILL_DIR), mine = join(dir, `${safe(session)}.json`);
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return ''; }
  // This chat works again: its turn has begun, and it stands still no more until the turn ends.
  const me = readJson(mine);
  if (me) writeAtomic(mine, JSON.stringify({ ...me, busy: now, prompted: true }));
  const recs = [], from = files.length > STILL.look ? (Math.floor(now / 60e3) * STILL.look) % files.length : 0;
  for (const f of [...files.slice(from), ...files.slice(0, from)].slice(0, STILL.look)) {
    const p = join(dir, f);
    if (p === mine) continue;
    const { rec, torn } = readRecord(p);
    if (torn) { try { if (now - statSync(p).mtimeMs > STILL.keepDays * 86400e3) unlinkSync(p); } catch { /* another chat was first */ } continue; }
    const days = (now - rec?.at) / 86400e3, done = rec?.note !== true || rec.told?.person === true;
    if (!rec || days > STILL.mostDays || (days > STILL.keepDays && done)) { try { unlinkSync(p); } catch { /* another chat was first */ } continue; }
    // Written by a clock ahead of this one: it counts from now.
    if (rec.since > now) { rec.since = now; rec.at = now; writeAtomic(p, JSON.stringify(rec)); }
    recs.push({ ...rec, path: p });
  }
  if (!recs.length) return '';
  const project = projectId(root), ready = new Map(), known = {}, called = new Map();
  // A record of an older version names its project in another way: its folder says which one it is.
  for (const rec of recs) if (rec.note === true && rec.root && rec.project !== project) { if (!called.has(rec.root)) called.set(rec.root, projectId(rec.root)); rec.project = called.get(rec.root); }
  const readyOf = (rec) => {
    if (!ready.has(rec.root)) { const text = readText(join(rec.root, PLAN_FILE)); ready.set(rec.root, text ? readyIn(rec.root, text, { keep, now, known }) : []); }
    // Without the jobs its person named as not for it.
    return ready.get(rec.root).find((id) => !rec.not?.includes?.(id)) ?? '';
  };
  const mergesIn = (id) => readJson(join(keep, MERGES_DIR, `${id}.json`))?.session, merger = String([project, ...olderIds(root)].map(mergesIn).find(Boolean) ?? '');
  const told = toTell(recs, { session, project, merger, typed: mayBeTyped(event.prompt), now, readyOf });
  for (const { rec, to } of told) {
    const { path, ...kept } = rec, was = kept.told ?? {};
    writeAtomic(path, JSON.stringify({ ...kept, told: { ...was, [to]: true, in: [...(Array.isArray(was.in) ? was.in : []), session].slice(-20) } }));
  }
  if (!told.length) return '';
  // Whether a person typed this prompt is known once the turn runs: this chat's next stop looks (untell).
  const by = told.filter((t) => t.to === 'person').map((t) => basename(t.rec.path));
  if (by.length && event.prompt_id) writeAtomic(mine, JSON.stringify({ v: 1, session, project, root, note: false, at: now, ...(me ?? {}), busy: now, prompted: true, tells: { prompt: String(event.prompt_id), of: by } }));
  for (const t of told) log({ session: cut(session, 40), case: 'told', to: t.to, of: cut(t.rec.session, 40), minutes: t.minutes, job: t.job, why: t.rec.why });
  // A chat that asked its person something needs the answer, not the order.
  const text = `AIsle: ${told.map((t) => t.text).join('; ')}.${told.some((t) => t.rec.why !== 'answer') ? ` Type there: ${TYPE_THIS}` : ''}`;
  const how = merger === session ? 'This chat merges here: say so in one line with your answer. Whether that chat gets a job is for you to weigh after what you are asked now; do not take it yourself unless your person asks.' : 'Say so to your person in one line with your answer; do not take the job for it unless they ask.';
  return JSON.stringify({ systemMessage: text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `${text}\n${how}` } });
}

/**
 * One hook event → what the hook prints ('' for nothing). `env`, `now` and `home` are the caller's, so a test runs it
 * as the hook does. Never throws.
 */
export async function keepAnswer(event, { env = process.env, now = Date.now(), home = homedir() } = {}) {
  let logPath = '';
  const log = (o) => { if (!logPath) return; try { mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 }); appendFileSync(logPath, `${JSON.stringify({ at: iso(now), ...o })}\n`); } catch { /* the log is the measure's */ } };
  try {
    if (!event || typeof event !== 'object' || Array.isArray(event) || !KEEP_HOOK_EVENTS.includes(event.hook_event_name)) return '';
    const name = event.hook_event_name;
    if (name === 'PostToolUse' && !/^mcp__.+__read_chat$/.test(String(event.tool_name ?? ''))) return '';
    const session = String(event.session_id ?? '');
    if (!session) return '';
    // An AIsle project with a written goal, or nothing at all.
    const root = await projectRoot(io, event.cwd || env.CLAUDE_PROJECT_DIR || process.cwd());
    if (!root || !goalLine(root)) return '';
    // keep: on, in the plugin's own data, outside the project and Claude's settings (findGoal reads it the same way).
    const data = dataFolder(env, home);
    if (insideFolder(data, root) || isClaudeSettings(data, home)) return '';
    const keep = join(data, KEEP_DIR);
    const settings = readText(join(keep, SETTINGS_FILE));
    if (keepSwitch(settings) !== 'on') return '';
    const goOn = goOnSwitch(settings);
    // The keeper can take the rule out with one line, "retired: keep going" (D126's undo).
    const gate = parseGate(keeperGateText(root) ?? '');
    if (gate.rules.keepGoing?.retired) return '';
    const recordsPath = join(keep, 'records', `${safe(session)}.jsonl`);
    const roomPath = join(keep, 'room', `${safe(session)}.json`);

    if (name === 'UserPromptSubmit') {
      const rec = promptRecord({ event, key: ensureKey(data), at: iso(now) });
      if (rec) { mkdirSync(dirname(recordsPath), { recursive: true, mode: 0o700 }); appendFileSync(recordsPath, `${JSON.stringify(rec)}\n`); }
      const odd = oddGoOn(settings);
      if (odd !== null) return tellOdd({ keep, odd, prompt: event.prompt });
      return goOn !== 'off' ? tellStill({ event, root, keep, session, now, log: (o) => { logPath = join(keep, 'keep-log.jsonl'); log(o); } }) : '';
    }
    const key = readKey(data);
    if (name === 'PostToolUse') {
      const rec = key ? await roomLimitRecord({ event, key, at: iso(now) }) : null;
      let old = null;
      try { old = JSON.parse(readText(roomPath) ?? 'null'); } catch { /* none */ }
      if (rec && !(old && Number(old.seq) >= rec.seq)) writeAtomic(roomPath, JSON.stringify(rec));
      return '';
    }

    // Stop. No key: no prompt was ever signed and no proof can be checked, so there is nothing to hold by.
    if (!key) return '';
    const records = readJsonl(readText(recordsPath) ?? '').filter((r) => r && r.session === session && verifyRecord(key, r));
    const tp = String(event.transcript_path ?? '');
    const mainText = tp ? readText(tp) ?? '' : '';
    const lines = readJsonl(mainText);
    const found = await findGoal(io, { root, data, session, transcript: lines, key, signedIds: records.map((r) => String(r.promptId)), home });
    const goal = found.goal;
    let room = null;
    try { room = JSON.parse(readText(roomPath) ?? 'null'); } catch { /* none */ }
    const still = (kept = '', job = '') => { try { return goOn !== 'off' ? stillAnswer({ event, root, keep, session, lines, text: mainText, kept, goal: job, tell: goOn === 'tell', records, room, key, env, now, log: (o) => { logPath = join(keep, 'keep-log.jsonl'); log(o); } }) : ''; } catch { return ''; } };
    if (!goal) return still(); // No known goal: the keep rule holds nothing and logs nothing.
    logPath = join(keep, 'keep-log.jsonl');
    const base = { session: cut(session, 40), job: cut(goal.id, 40), source: goal.source ?? '' };
    if (!HELD_KINDS.includes(goal.kind) && goal.standAside !== true) { log({ ...base, case: 'not held', kind: goal.kind }); return still(); }
    // The person's word must be readable before a hold: the newest prompt they typed has its signed record.
    const typed = typedPrompts(lines);
    const newest = typed.at(-1);
    if (!newest || !records.some((r) => String(r.promptId) === newest.promptId)) { log({ ...base, case: 'not held', why: newest ? 'the newest typed prompt has no record' : 'no typed prompt seen' }); return still(); }

    const limits = keepLimitsOf(gate);
    const head = git(root, ['rev-parse', 'HEAD']);
    const porcelain = git(root, ['status', '--porcelain', '--untracked-files=normal']);
    const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    const state = {
      head: head ? head.trim() : '',
      dirty: porcelain === null ? true : dirtyOf(porcelain),
      proof: readText(join(root, PROOF_FILE)),
      key,
      branch: branch ? branch.trim() : '',
      machine: env.AISLE_MACHINE || hostname(),
      headless: headlessOf(lines),
      records,
      transcript: lines,
      room,
      posts: ownPosts(lines).map((p) => ({ text: p.body, self: true, at: p.at ? iso(p.at) : '' })),
      localNow: localNow(new Date(now)),
      now,
      tokens: chatTokens(tp, mainText, now, limits.windowMinutes),
    };
    const holdPath = join(keep, 'holds', `${safe(goal.id)}.json`);
    let hold = null;
    try { hold = JSON.parse(readText(holdPath) ?? 'null'); } catch { /* none */ }
    const r = keepStop({ event, goal, state, hold, limits });
    if (r.next !== undefined && r.next !== hold) writeAtomic(holdPath, JSON.stringify(r.next ?? null));
    log({ ...base, decision: r.decision, line: r.line, ...r.log, ...(r.stalled ? { stalled: r.stalled } : {}) });
    if (r.decision === 'block' && r.message) return JSON.stringify({ decision: 'block', reason: r.message });
    const more = still(r.case === 'cap' && r.line === KEEP_LINES.perChat ? 'chat cap' : r.case, goal.id);
    if (!r.stalled) return more;
    const and = more ? JSON.parse(more) : {};
    return JSON.stringify({ ...and, systemMessage: [r.stalled, and.systemMessage].filter(Boolean).join('\n') });
  } catch (e) {
    log({ case: 'error', error: cut(e?.message || String(e), 120) });
    return '';
  }
}

// Run as the hook, not imported: compared as sleep.mjs compares, by the real path, in any case.
const realPath = (p) => { let r; try { r = realpathSync(p); } catch { r = resolve(p); } return process.platform === 'win32' ? r.toLowerCase() : r; };
const isMain = Boolean(process.argv[1]) && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url));
if (isMain) {
  let input = '';
  try { input = readFileSync(0, 'utf8'); } catch { /* no input */ }
  let event = null;
  try { event = JSON.parse(input); } catch { /* not JSON: nothing to do */ }
  keepAnswer(event).then((out) => { if (out) process.stdout.write(`${out}\n`); process.exitCode = 0; }, () => { process.exitCode = 0; });
}
