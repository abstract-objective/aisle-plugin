// D126's keep rule, wired (job kg4): the one file the keep's command hooks in hooks.json run, as a process of its own, so
// the hooks module (index.mjs) never loads it and nothing here can stop the self-update loading. Three events:
//   UserPromptSubmit                 a signed record of each prompt (its id, its hash, whether it sets a limit; never its
//                                    text), gate.mjs promptRecord(), so the Stop can tell the person's own word (D126 (3c));
//   PostToolUse on read_chat         a signed record of the newest [your user] line's limit, keep.mjs roomLimitRecord();
//   Stop                             keep.mjs findGoal(), then gate.mjs keepStop() on what this file reads: the proof, git,
//                                    the transcript, the records, and GATE.md lines 25 to 28 from the keeper's clone.
// It acts only in an AIsle project with a written goal (aisle/GOAL.md line 1, D203, and aisle/PLAN.md, where a job's
// checks live), only where the plugin's own data says `keep: on` (design 3a), and holds only a chat whose known goal
// (D126 (1)) is a job it can prove. Anything else prints nothing and holds nothing: a chat with no known goal stops as it
// did before kg4. hooks.json's shell line checks the switch and aisle/GOAL.md before node starts, so on a computer
// without `keep: on` node never runs.
//
// What it writes, all in the plugin's data folder (`.aisle-keep/`, outside every worktree, D126's privacy line):
// records/<session>.jsonl, room/<session>.json, holds/<job>.json (keepStop's record, per job, so the 40-per-job cap spans
// sessions) and keep-log.jsonl (each Stop's case and counts, no text). The proof key is made here, as tools/oversee.mjs
// makes it (32 random bytes, created with "wx"), the first time a prompt needs signing.
//
// A usage or token limit is never a reason this file holds a chat or lets it go (Ofir, #1607): Claude Code ends a turn
// that hits one with StopFailure, which no keep hook runs on, and the reason a hold gives names the next check only.
// Fail-open: anything it cannot read or do ends the hook with exit 0 and no answer, so a bug never traps a chat.

import { readFileSync, writeFileSync, appendFileSync, mkdirSync, renameSync, readdirSync } from 'node:fs';
import { join, resolve, dirname, basename, isAbsolute } from 'node:path';
import { homedir, hostname } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { keepStop, promptRecord, verifyRecord, readJsonl, transcriptUsage, transcriptFilesOf, dirtyOf, parseGate, keepLimitsOf, cut, PROOF_FILE, GATE_FILE } from './gate.mjs';
import { findGoal, projectRoot, roomLimitRecord, typedPrompts, ownPosts, keepSwitch, insideFolder, isClaudeSettings, KEEP_DIR, SETTINGS_FILE } from './keep.mjs';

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

/** GATE.md as the keeper wrote it: the main clone's (the worktree's .git file names it), else the project's own when it is that clone. */
export function keeperGateText(root) {
  try {
    const dotGit = join(root, '.git');
    const pointer = readText(dotGit);
    let main = root;
    if (pointer != null) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(pointer);
      if (!m) return null;
      const gitdir = isAbsolute(m[1]) ? m[1] : resolve(root, m[1]);
      const commonText = readText(join(gitdir, 'commondir'));
      if (commonText == null) return null;
      const common = resolve(gitdir, commonText.trim());
      if (basename(common) !== '.git') return null;
      main = dirname(common);
    }
    return readText(join(main, GATE_FILE));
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

function git(root, args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? String(r.stdout ?? '') : null;
}

/** A headless run (claude -p) by the transcript's own entrypoint: the reason then says "Wall:" in place of "Need:". */
const headlessOf = (lines) => { for (let i = lines.length - 1; i >= 0; i--) { const e = lines[i]?.entrypoint; if (e) return /^sdk/i.test(String(e)); } return false; };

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
    if (keepSwitch(readText(join(keep, SETTINGS_FILE))) !== 'on') return '';
    // The keeper can take the rule out with one line, "retired: keep going" (D126's undo).
    const gate = parseGate(keeperGateText(root) ?? '');
    if (gate.rules.keepGoing?.retired) return '';
    const recordsPath = join(keep, 'records', `${safe(session)}.jsonl`);
    const roomPath = join(keep, 'room', `${safe(session)}.json`);

    if (name === 'UserPromptSubmit') {
      const rec = promptRecord({ event, key: ensureKey(data), at: iso(now) });
      if (rec) { mkdirSync(dirname(recordsPath), { recursive: true, mode: 0o700 }); appendFileSync(recordsPath, `${JSON.stringify(rec)}\n`); }
      return '';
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
    if (!goal) return ''; // No known goal: the stop goes through as before kg4; nothing is printed or written.
    logPath = join(keep, 'keep-log.jsonl');
    const base = { session: cut(session, 40), job: cut(goal.id, 40), source: goal.source ?? '' };
    if (!HELD_KINDS.includes(goal.kind) && goal.standAside !== true) { log({ ...base, case: 'not held', kind: goal.kind }); return ''; }
    // The person's word must be readable before a hold: the newest prompt they typed has its signed record.
    const typed = typedPrompts(lines);
    const newest = typed.at(-1);
    if (!newest || !records.some((r) => String(r.promptId) === newest.promptId)) { log({ ...base, case: 'not held', why: newest ? 'the newest typed prompt has no record' : 'no typed prompt seen' }); return ''; }

    const limits = keepLimitsOf(gate);
    let room = null;
    try { room = JSON.parse(readText(roomPath) ?? 'null'); } catch { /* none */ }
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
    if (r.stalled) return JSON.stringify({ systemMessage: r.stalled });
    return '';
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
