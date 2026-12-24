// D126's keep rule, wired (job kg4): the one file the keep's command hooks in hooks.json run, as a process of its own, so
// the hooks module (index.mjs) never loads it and nothing here can stop the self-update loading. Three events:
//   UserPromptSubmit                 a signed record of each prompt (its id, its hash, whether it sets a limit; never its
//                                    text), gate.mjs promptRecord(), so the Stop can tell the person's own word (D126 (3c));
//   PostToolUse on read_chat         a signed record of the newest [your user] line's limit, keep.mjs roomLimitRecord();
//   Stop                             keep.mjs findGoal(), then gate.mjs keepStop() on what this file reads: the proof, git,
//                                    the transcript, the records, and GATE.md lines 25 to 28 from the keeper's clone.
// Job kg15 added the chat that stands still (keep.mjs section 7): a stop the keep rule lets through is written down when a
// job of the plan is ready (stillAnswer), and a prompt in another chat of the project tells of a chat that has stood still
// so for half an hour (tellStill). It holds no stop. `go on: off` in settings.txt turns off only that; `go on: on`, which
// also sends the chat on, is not released.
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

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, renameSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import { join, resolve, dirname, basename, isAbsolute } from 'node:path';
import { homedir, hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { keepStop, promptRecord, verifyRecord, readJsonl, transcriptUsage, transcriptFilesOf, dirtyOf, parseGate, keepLimitsOf, KEEP_LINES, personLimit, waitingOn, usageWall, cut, PROOF_FILE, GATE_FILE } from './gate.mjs';
import { findGoal, projectRoot, roomLimitRecord, typedPrompts, ownPosts, keepSwitch, insideFolder, isClaudeSettings, jobFileId, planJobs, KEEP_DIR, SETTINGS_FILE, JOB_FILE, PLAN_FILE } from './keep.mjs';
import { STILL, STILL_DIR, GIVEN_DIR, MERGES_DIR, goOnSwitch, readyJobs, pastJobs, openStageOf, ownersOf, chatState, stillStop, wakeWords, lineWords, sayWords, toTell, mayBeTyped } from './keep.mjs';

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
  return r.status === 0 ? String(r.stdout ?? '') : null;
}

/** A headless run (claude -p) by the transcript's own entrypoint: the reason then says "Wall:" in place of "Need:". */
const headlessOf = (lines) => { for (let i = lines.length - 1; i >= 0; i--) { const e = lines[i]?.entrypoint; if (e) return /^sdk/i.test(String(e)); } return false; };

// ---- A chat that stands still while a job is ready (job kg15; the rules are keep.mjs section 7) ---------------------

/** Each of this part's git reads is given up after this: a prompt's hook has 10 seconds for three of them. */
const GIT_MS = 3000;

/** A project's name in the data: a hash of the .git folder its worktrees share, so every chat of it has the same. */
function projectId(root) {
  const g = resolve(commonGit(root) ?? root);
  return createHash('sha256').update(process.platform === 'win32' ? g.toLowerCase() : g).digest('hex').slice(0, 16);
}

/**
 * The ready jobs of a folder's plan, less what this computer knows to be taken or over: a noted take, a young branch of its
 * name, and what the main branch's plan shows done or in somebody's hands (a worktree's plan is as old as its base; the
 * copy read is the one last fetched).
 */
function readyIn(root, planText, { keep, now, own = [], known = {} }) {
  const list = readyJobs(planText, { now, own, stage: openStageOf(readText(join(root, 'aisle', 'STAGE.md'))), archive: () => readText(join(root, 'aisle', 'PLAN-DONE.md')) ?? '' });
  if (!list.length) return list;
  // `known`: the same for every folder of a project, so a caller that asks for several reads it once.
  known.taken ??= takenHere(root, { keep, now });
  known.past ??= mainPast(root);
  return list.filter((id) => own.includes(id) || (!known.taken.has(id.toLowerCase()) && !known.past.has(id)));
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

/**
 * Names a job to this chat → whether it has it: the note is made with "wx", so of two chats that stop at one moment one
 * gets the job, and a note STILL.givenHours old is moved aside first, which again only one of them can do.
 */
function giveJob(keep, project, id, session, now) {
  const p = join(keep, GIVEN_DIR, `${project}-${safe(id)}.json`);
  const fresh = (path) => {
    const note = readJson(path);
    if (note?.session === session) return false;
    let at = Number(note?.at);
    if (!Number.isFinite(at)) { try { at = statSync(path).mtimeMs; } catch { return false; } }
    return Math.abs(now - at) < STILL.givenHours * 3600e3;
  };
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

/** A stop the keep rule let through → what to print: a held stop with the next ready job, the one line, or ''. */
function stillAnswer({ event, root, keep, session, lines, kept = '', goal = '', tell = false, records, room, key, env, now, log }) {
  const planText = readText(join(root, PLAN_FILE));
  if (planText == null || planText.length > STILL.planMost) return '';
  const plan = planJobs(planText);
  const chat = chatState(lines, { plan, jobFile: jobFileId(readText(join(root, JOB_FILE)) ?? '') });
  const project = projectId(root), recPath = join(keep, STILL_DIR, `${safe(session)}.json`), old = readJson(recPath);
  if (chat.merged) {
    const p = join(keep, MERGES_DIR, `${project}.json`), had = readJson(p);
    if (!(Number(had?.at) >= chat.merged && had.at <= now)) writeAtomic(p, JSON.stringify({ session, at: chat.merged }));
  }
  const r = stillStop({
    chat, plan, event, kept, goal, tell, rec: old, prompted: !old || old.prompted === true, now, usage: usageWall, owners: ownersOf(planText),
    timer: waitingOn({ event, localNow: localNow(new Date(now)) })?.on === 'cron',
    limit: personLimit({ records, transcript: lines, room, key }).from,
    ready: (own) => readyIn(root, planText, { keep, now, own }),
    give: (id) => giveJob(keep, project, id, session, now),
  });
  // Written before a word is said: a wake that can't be counted is not given.
  if (old || r.note || r.act !== 'quiet') {
    // A held stop goes on as a turn: `busy` until its next stop, so a chat whose program closes in it is told of too.
    const goes = r.act === 'wake' || r.act === 'line', blip = !old?.busy || now - old.busy < STILL.turnMinutes * 60e3;
    const on = r.note && !goes && old?.note === true && old.word === chat.word?.id && old.mark === chat.mark && old.since <= now && blip;
    writeAtomic(recPath, JSON.stringify({ v: 1, ...(old ?? {}), ...(r.rec ?? {}), session, project, root, note: r.note || goes, why: r.why, since: on ? old.since : now, told: on ? old.told ?? {} : {}, busy: goes ? now : 0, prompted: false, at: now }));
  }
  if (r.act !== 'quiet') log({ session: cut(session, 40), case: 'still', act: r.act, job: cut(r.job, 40), wakes: r.rec.wakes });
  const machine = chat.machine || String(env.AISLE_MACHINE || hostname()).toLowerCase();
  if (r.act === 'wake') return JSON.stringify({ decision: 'block', reason: wakeWords({ job: r.job, machine, room: chat.room, held: r.held, sends: chat.merged > 0 }) });
  if (r.act === 'line') return JSON.stringify({ decision: 'block', reason: lineWords({ machine }) });
  return r.act === 'say' ? JSON.stringify({ systemMessage: sayWords({ job: r.job }) }) : '';
}

/** A prompt → the line that tells this chat and its person of the project's chats that stand still, or ''. */
function tellStill({ event, root, keep, session, now, log }) {
  const dir = join(keep, STILL_DIR), mine = join(dir, `${safe(session)}.json`);
  let files = [];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return ''; }
  const recs = [];
  for (const f of files) {
    const p = join(dir, f), rec = readJson(p);
    // This chat works again: its turn has begun, and it stands still no more until the turn ends.
    if (p === mine) { if (rec) writeAtomic(p, JSON.stringify({ ...rec, busy: now, prompted: true })); continue; }
    const days = (now - rec?.at) / 86400e3, done = rec?.note !== true || rec.told?.person === true;
    if (!rec || days > STILL.mostDays || (days > STILL.keepDays && done)) { try { unlinkSync(p); } catch { /* another chat was first */ } continue; }
    // Written by a clock ahead of this one: it counts from now.
    if (rec.since > now) { rec.since = now; rec.at = now; writeAtomic(p, JSON.stringify(rec)); }
    recs.push({ ...rec, path: p });
  }
  if (!recs.length) return '';
  const project = projectId(root), ready = new Map(), known = {};
  const readyOf = (rec) => {
    if (!ready.has(rec.root)) { const text = readText(join(rec.root, PLAN_FILE)); ready.set(rec.root, text ? readyIn(rec.root, text, { keep, now, known })[0] ?? '' : ''); }
    return ready.get(rec.root);
  };
  const merger = String(readJson(join(keep, MERGES_DIR, `${project}.json`))?.session ?? '');
  const told = toTell(recs, { session, project, merger, typed: mayBeTyped(event.prompt), now, readyOf });
  for (const { rec, to } of told) {
    const { path, ...kept } = rec, was = kept.told ?? {};
    writeAtomic(path, JSON.stringify({ ...kept, told: { ...was, [to]: true, in: [...(Array.isArray(was.in) ? was.in : []), session].slice(-20) } }));
  }
  if (!told.length) return '';
  for (const t of told) log({ session: cut(session, 40), case: 'told', to: t.to, of: cut(t.rec.session, 40), minutes: t.minutes, job: t.job, why: t.rec.why });
  const text = `AIsle: ${told.map((t) => t.text).join('; ')}.`;
  const how = merger === session ? 'This chat merges here: say so in one line with your answer. Whether that chat gets a job is for you to weigh after what you are asked now; do not take it yourself unless your person asks.' : 'Say so to your person in one line with your answer; do not take the job for it unless they ask.';
  return JSON.stringify({ systemMessage: text, hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: `${text} ${how}` } });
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
    const still = (kept = '', job = '') => { try { return goOn !== 'off' ? stillAnswer({ event, root, keep, session, lines, kept, goal: job, tell: goOn === 'tell', records, room, key, env, now, log: (o) => { logPath = join(keep, 'keep-log.jsonl'); log(o); } }) : ''; } catch { return ''; } };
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
    return r.stalled ? JSON.stringify({ ...(more ? JSON.parse(more) : {}), systemMessage: r.stalled }) : more;
  } catch (e) {
    log({ case: 'error', error: cut(e?.message || String(e), 120) });
    return '';
  }
}

// Run as the hook, not imported: compared as sleep.mjs compares, since on Windows the drive letter's (or a folder's) case
// in argv may differ from import.meta.url's, and a case-sensitive compare then ran nothing (b17 review R2 finding 7).
const selfPath = fileURLToPath(import.meta.url);
const startedPath = process.argv[1] ? resolve(process.argv[1]) : '';
const isMain = process.platform === 'win32' ? startedPath.toLowerCase() === selfPath.toLowerCase() : startedPath === selfPath;
if (isMain) {
  let input = '';
  try { input = readFileSync(0, 'utf8'); } catch { /* no input */ }
  let event = null;
  try { event = JSON.parse(input); } catch { /* not JSON: nothing to do */ }
  keepAnswer(event).then((out) => { if (out) process.stdout.write(`${out}\n`); process.exitCode = 0; }, () => { process.exitCode = 0; });
}
