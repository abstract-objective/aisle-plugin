#!/usr/bin/env node
// The foreman (job cl6, D113 (2) and (7), D74; research/R30-core-loop/part1a-data-dispatch-chain.md §2, part2 §3 and
// §5a, revise.md T6, T10, T16, T21): one small process per machine that claims jobs from the room, makes a worktree
// for each with .aisle-job and a brief, runs one `claude -p` per job with its caps, posts `Running:` every 10 minutes,
// ends a run at its cap by the pid it recorded, commits what is on disk, pushes the job branch and posts `Done:`.
//
//   node plugins/aisle/scripts/foreman.mjs --machine M [--room FILE] [options]
//     --machine M         this machine's name, as its Claim: lines say it (letters, digits, ".", "_", "-"; at most 32)
//     --room FILE         the room as the machine's listening chat saves it (read_chat's text, a saved tool result, or
//                         its JSON), read again at every tick (default: room.json in the state folder, the file the
//                         plugin's hooks/foreman-outbox.mjs keeps from the listening chat's posts and reads, job cl6b)
//     --outbox FILE       where the foreman's room lines go, one JSON line each ({ at, text }), for the listening chat to
//                         post (default: outbox.jsonl in the state folder). The foreman is not a room client (T16): it
//                         holds no AIsle key, and every line it wants posted is also printed as "post: <line>"
//     --slots N           workers at once (default 3; never above aisle/GATE.md's "workers per machine")
//     --owner NAME        the folder owner's person: only their Send: lines start jobs (D74), never an assistant's, and
//                         only those the room marks [your user] for this computer's own chat: a name alone starts nothing
//     --self              also take the next job itself when nothing sent waits (D167, aisle/WORKER.md "When nothing is
//                         sent"), as `node tools/job.mjs next` gives it; its Claim: ends with "self"
//     --hours N           with --self: skip a job whose hours: is over N (job cl13)
//     --repo DIR          the clone (default: the nearest folder up from here that holds aisle/PLAN.md)
//     --tools DIR         the project whose tools/job.mjs and engine/ the foreman runs (default: the clone)
//     --worktrees DIR     where job worktrees go (default: .claude/worktrees in the clone, part2 §1)
//     --remote R          default origin; --base B: the default branch (default: the remote's HEAD, else master)
//     --setup "<cmd>"     the project's setup command, run first in each new worktree (D74 amended: a worktree never
//                         built failed 576 of 577 tests); default: a "Setup: <cmd>" line in aisle/GOAL.md, else none
//     --worker "<cmd>"    the worker's command instead of claude -p (a stub in tests), split at spaces ("..." one word); it
//                         gets the brief on stdin, runs in the worktree, and must stay until its work is done: its end is
//                         the run's end, whatever it left running. Without it the real command runs, and the
//                         foreman refuses to start where wall 49 is not done (on Windows: only inside WSL2)
//     --pay-by-key        let workers cost money for each request, by an API key, a cloud provider or usage credits that
//                         this computer or account has. Only the person who pays may choose it; an assistant never adds
//                         it by itself. Without it a worker runs on the plan, or does not start (job wk1, below)
//     --data DIR          the plugin's data folder for job.mjs's give-back notes (default: job.mjs's own)
//     --state DIR         this foreman's own files: recorded pids, outbox, the runs JSON with its arm (default: the
//                         clone's git folder, aisle-foreman/<machine>; never committed)
//     --project P --room-name R   named in the chain packet's first line
//     --tick S            seconds between ticks (default 60)
//     --dry-run           read the room, the plan and the gate once, print what it would claim, post and start nothing
//                         (with nothing to claim, its "foreman:" lines say why: the room file, the gate)
//
// It posts `Slots: <machine> <total> free <n>` once at its start (again only when the room's last one says another
// total). The claim (part1a §2b step 2, part2 §3 "Two foremen claim one job"): the jobs a Send: line names, and with --self the
// jobs `next` gives, filtered by job.mjs's takeable() (queued, owner AI, a test or judge check, no live Claim:, no
// Done: waiting for its merge). It posts `Claim: <job> <machine>`, then reads the room again: the job is its only when
// job.mjs's openClaim() says the earliest open Claim: of the job is this machine's own. Otherwise it yields and posts
// nothing; a claim the room does not show within 10 minutes is dropped. Only then does it make the worktree.
//
// The run: `git worktree add --no-track -b <job>-work .claude/worktrees/<job>-work <remote>/<base>`, the setup command,
// `node tools/job.mjs take <job>` (writes .aisle-job), the brief in .aisle-job.brief (the packet, the mission file, the
// checks, when to stop), then the worker with the brief on stdin and AISLE_JOB=<job> in its environment. Each tick
// counts its turns and tokens from stream-json (numbers only), asks the gate's foremanTick (turns and minutes per job,
// cl4) and ends the run at a deny; with neither the worktree nor the worker's output changed for 30 minutes it ends
// the run too (the no-save alarm, a frozen call) and gives the job back with `Stalled: <job> <machine> <n> min no
// save`. Every 10 minutes it posts `Running: <job> <machine> <hh:mm>Z` and commits the worktree from outside (T6).
// At the end: the runs JSON (aisle/runs/<job>-<try>.json: numbers, ids and times, no text, no path, no arm, T3),
// a commit of what is on disk ("(unfinished)" after a kill), `node tools/job.mjs release`, the push of the job branch
// (retried every 5 minutes for 2 hours) and `Done: <job> <commit> branch <branch> <n> min ended <how>`.
// The kill is by the recorded pid only: taskkill /T on Windows, the process group on Linux and macOS.
//
// Who pays (job wk1, who-pays.mjs): `claude -p` uses an API key in its environment before the plan and asks nobody. So the
// variables that pay by use are taken out of the worker's environment (never the person's) and fast mode is off there.
// Before a job is claimed and again in its worktree the foreman asks who pays; when it is not the plan, nothing starts, and
// one sentence says what to do, on its screen and once in the room. A run whose first line names a key or fast mode all the
// same is ended at once and given back, and so is one that goes on past the plan's limit on usage credits; then nothing is
// claimed until that limit starts anew or another plan signs in. With --pay-by-key none of this holds, and the run's first Running: line says it. A
// --worker command that is not `claude` itself loses the paid variables too and is ended the same way when it prints
// Claude Code's lines, but it is not asked who pays before it starts.
//
// The listening chat's half (job cl6b, T16): at its start the foreman writes link.json in <git common dir>/aisle-foreman/
// <machine>, naming its outbox and room file. The plugin's hooks/foreman-outbox.mjs, in the folder's listening chat,
// wakes that chat when the outbox has a line not yet posted, marks each line the room took, and keeps the room file from
// the chat's posts and reads, with `through`: the #seq up to which it holds the room whole. With such a file the foreman
// claims nothing before it holds a stretch of the room, and decides its claim only once through reaches it. And (job
// cl6c) it claims and decides nothing while that stretch starts less than CLAIM_HOURS ago and after #1: a Claim: before
// it, still open, would be unseen (the first stretch is the newest 100 messages).
//
// A restart (job cl6b): every run is kept in <state>/runs.json with what it needs. A foreman started again adopts what
// an earlier one left: a pending claim waits on as before; a worker still alive whose command line and start time match
// the ones recorded at its spawn is watched again (its caps and the no-save alarm go on, and it is ended by its recorded
// pid only after that match); a worker gone is ended "lost": what is on disk is committed, the branch pushed and Done:
// posted; a run that was ending or pushing finishes; a Done: line recorded but not in the outbox is posted. A worker is
// never started again for a run that had one.
//
// Exit 0 when stopped, 1 on an error or a refusal (one line on stderr), 2 on a wrong command.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, appendFileSync, renameSync, readdirSync, statSync, unlinkSync, openSync, closeSync, fsyncSync } from 'node:fs';
import { join, resolve, dirname, relative, isAbsolute, delimiter, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { readJob, parseGate, jobCaps, foremanStart, foremanTick, diffSecretHits, JOB_FILE } from '../hooks/gate.mjs';
import { PAY_BY_KEY, creditsIn, creditsNear, creditsPay, isClaude, paidInInit, planEnv, whoPays } from './who-pays.mjs';

export const RUNNING_MINUTES = 10;
export const NO_SAVE_MINUTES = 30;
export const VOID_MINUTES = 10;
export const PUSH_RETRY_MINUTES = 5;
export const PUSH_GIVE_UP_MINUTES = 120;
export const PLAN_FETCH_MINUTES = 5;
export const TICK_SECONDS = 60;
/** A gap between two ticks longer than this is a sleep: it is not running time (part2 §3, D74's caps in running time). */
export const SLEEP_GAP_MINUTES = 5;
export const KILL_GRACE_MS = 10_000;
/** A worker has ended and something it started still holds its output open: after this long with nothing said, the run is over. */
export const DRAIN_MS = 5_000;
/** A process is the worker recorded only when it started within this of the recorded spawn (job cl6b's restart). */
export const PROC_SLACK_MS = 5_000;
/** How long a foreman waits after taking the lock before it reads it again, to see it is still its own (job cl6c). */
export const LOCK_SETTLE_MS = 100;
export const LINK_FILE = 'link.json';
/** Wall 49's Claude Code (docs/WALLS.md: `@anthropic-ai/claude-code@2.1.299`). */
export const WALL49_CLAUDE = '2.1.299';
export const BRIEF_FILE = '.aisle-job.brief';
export const RUNS_DIR = 'aisle/runs';
export const MODELS = Object.freeze(['haiku', 'sonnet', 'opus']);
/** How a run ended, the runs JSON's "ended" (part1a §2b step 7, plus the foreman's own). */
export const ENDS = Object.freeze(['result', 'exit', 'failed', 'turns', 'time', 'no-save', 'env', 'stopped', 'lost', 'key']);
export const MACHINE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const JOB_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

const PLAN_FILE = 'aisle/PLAN.md';
const DONE_FILE = 'aisle/PLAN-DONE.md';
const GATE_FILE = 'aisle/GATE.md';
const GOAL_FILE = 'aisle/GOAL.md';
const DRAW_FILE = 'aisle/runs/DRAW.md';
const MIN = 60_000;
const HERE = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(HERE, '..');

// ---- 1. Pure parts ---------------------------------------------------------------------------------------------------

/** A runs JSON's strings: ids, times, model names and enums; no space, no slash, no backslash, so no text and no path. */
export const SAFE_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,63}$/;
const DRIVE = /^[A-Za-z]:/;

/**
 * The runs JSON → its problems ([] when clean): every key and string value SAFE_VALUE (so no sentence and no path), no
 * drive letter, and no "arm" or "chain" anywhere (revise.md T3: the arm stays off every branch until the verdicts, and
 * the judge's folder must not hold the word). Numbers, booleans and null pass.
 */
export function runsProblems(value, at = '') {
  const out = [];
  const str = (s, where) => {
    if (!SAFE_VALUE.test(s) || DRIVE.test(s)) out.push(`${where || 'value'}: not an id, a time or a number`);
    else if (/arm|chain/i.test(s)) out.push(`${where || 'value'}: names the arm`);
  };
  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    if (typeof value === 'number' && !Number.isFinite(value)) out.push(`${at}: not a finite number`);
    return out;
  }
  if (typeof value === 'string') { str(value, at); return out; }
  if (Array.isArray(value)) { value.forEach((v, i) => out.push(...runsProblems(v, `${at}[${i}]`))); return out; }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      str(k, `${at}.key`);
      out.push(...runsProblems(v, at ? `${at}.${k}` : k));
    }
    return out;
  }
  out.push(`${at}: a ${typeof value}`);
  return out;
}

/** A record with every field that has a problem left out (fail closed), and how many were left out. */
export function safeRecord(record) {
  const out = {};
  let dropped = 0;
  for (const [k, v] of Object.entries(record)) {
    if (runsProblems({ [k]: v }).length) dropped++;
    else out[k] = v;
  }
  if (dropped) out.dropped = dropped;
  return out;
}

/** A command line → its words: split at spaces, a "double-quoted" part one word (a path with a space). No escapes. */
export function words(s) {
  const out = [];
  for (const m of String(s ?? '').matchAll(/"([^"]*)"|(\S+)/g)) out.push(m[1] ?? m[2]);
  return out;
}

/** Whether version a ("2.1.217") is below b ("2.1.299"); '' or junk is below anything. */
export function versionBelow(a, b) {
  const pa = /^(\d+)\.(\d+)\.(\d+)/.exec(String(a || ''));
  const pb = /^(\d+)\.(\d+)\.(\d+)/.exec(String(b || ''));
  if (!pa) return true;
  for (let i = 1; i <= 3; i++) { if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) < Number(pb[i]); }
  return false;
}

/**
 * Wall 49 (docs/WALLS.md): before the real worker command, the machine must sandbox it. → '' or the refusal.
 * On native Windows Claude Code runs commands unsandboxed (D74 amended 2026-10-20), so the worker runs inside WSL2; there
 * the sandbox needs socat and Claude Code 2.1.299 or newer (wall 49's one paste). Facts: { platform, wsl, socat, claudeVersion }.
 */
export function wallProblem({ platform = process.platform, wsl = false, socat = false, claudeVersion = '' } = {}) {
  if (platform === 'win32') return 'a worker on Windows runs inside WSL2, where Claude Code sandboxes its commands (D74, amended 2026-10-20); start the foreman inside WSL2, after wall 49 (docs/WALLS.md)';
  if (wsl && !socat) return 'wall 49 is not done on this machine: WSL2 has no socat, so the sandbox cannot hold a command that starts cmd.exe (docs/WALLS.md wall 49)';
  if (wsl && versionBelow(claudeVersion, WALL49_CLAUDE)) return `wall 49 is not done on this machine: Claude Code ${claudeVersion || 'is not found'}${claudeVersion ? ` is older than ${WALL49_CLAUDE}` : ''} (docs/WALLS.md wall 49)`;
  return '';
}

/** This machine's facts for wallProblem. */
export function wallFacts({ platform = process.platform, env = process.env } = {}) {
  let wsl = false;
  if (platform === 'linux') {
    if (env.WSL_DISTRO_NAME) wsl = true;
    else { try { wsl = /microsoft/i.test(readFileSync('/proc/version', 'utf8')); } catch { wsl = false; } }
  }
  const onPath = (name) => String(env.PATH || '').split(delimiter).some((d) => d && existsSync(join(d, name)));
  let claudeVersion = '';
  try { claudeVersion = /(\d+\.\d+\.\d+)/.exec(execFileSync('claude', ['--version'], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] }))?.[1] || ''; } catch { claudeVersion = ''; }
  return { platform, wsl, socat: onPath('socat'), claudeVersion };
}

/**
 * The real worker's command (part1a §2b step 5): claude -p with the job's turn cap and model, no MCP server at all
 * (--strict-mcp-config with none given, D74: workers get no AIsle MCP), stream-json for the numbers, acceptEdits (never
 * bypassPermissions, D74; a user's default mode is overridden), and this plugin loaded for the gate's hooks
 * (hooks-measured.md §5: a claude -p run loads them with --plugin-dir). The brief goes on stdin.
 */
export function claudeArgs({ turns, model, pluginDir = PLUGIN_ROOT }) {
  return ['claude', '-p', '--max-turns', String(turns), '--model', model, '--strict-mcp-config', '--output-format', 'stream-json',
    '--verbose', '--permission-mode', 'acceptEdits', '--plugin-dir', pluginDir];
}

/** The model a job runs on: its model: field, else opus (aisle/WORKER.md "Model. Opus; Fable never"). */
export function modelOf(node) {
  const m = String(node?.model || '').trim().toLowerCase();
  if (/fable/.test(m)) throw new Error(`job ${node.id} names model ${m}: Fable never runs a worker (his rule, 2026-10-05)`);
  return MODELS.includes(m) ? m : 'opus';
}

/** A message from an assistant (read_chat's "(agent)", or a JSON message's kind), never a person's. */
export const fromAssistant = (m) => m?.agent === true || m?.authorKind === 'agent' || m?.kind === 'agent';

/**
 * The newest Send: line from the folder owner's own person (D74: never an assistant) → { seq, at, jobs: [{ id, chain }] }
 * or null. Their own as the room marks it for this computer's chat ([your user]), and under their name; with `own` false,
 * under their name alone, for a note. A token is "<job>" or "<job>:once" / "<job>:every" (the arm a batch drew,
 * aisle/runs/DRAW.md rule 4).
 */
export function sendOf(messages, owner, own = true) {
  const who = String(owner || '').trim().toLowerCase();
  if (!who) return null;
  let found = null;
  const list = Array.isArray(messages) ? messages : [];
  for (const m of list) {
    if (fromAssistant(m) || (own && m?.own !== true)) continue;
    if (String(m?.author ?? m?.authorName ?? '').trim().toLowerCase() !== who) continue;
    for (const line of String(m?.body ?? m?.text ?? '').split(/\r?\n/)) {
      const s = /^\s*Send:\s+(.+?)\s*$/.exec(line);
      if (!s) continue;
      const jobs = [];
      for (const tok of s[1].split(/[\s,]+/)) {
        const t = /^([A-Za-z0-9][A-Za-z0-9._-]{0,39}?)(?::(once|every))?$/.exec(tok);
        if (t && !jobs.some((j) => j.id === t[1])) jobs.push({ id: t[1], chain: t[2] || 'every' });
      }
      const seq = m?.seq != null && Number.isFinite(Number(m.seq)) ? Number(m.seq) : null;
      const at = Date.parse(m?.createdAt ?? m?.at ?? '');
      if (!found || (seq !== null && found.seq !== null ? seq > found.seq : at >= found.at)) found = { seq, at, jobs };
    }
  }
  return found;
}

/** aisle/runs/DRAW.md → the job ids in its batch blocks (the foreman refuses a sent job in none, part 3 §2a). */
export function drawnJobs(text) {
  const ids = new Set();
  let inBatch = false;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (/^##\s+Batch\s+\d+/i.test(line)) { inBatch = true; continue; }
    if (/^##\s/.test(line)) { inBatch = false; continue; }
    const m = inBatch && /^job\s+(\S+)\s+\|/.exec(line);
    if (m) ids.add(m[1]);
  }
  return ids;
}

/** aisle/GOAL.md's "Setup: <cmd>" line (D74 amended: one setup command per project), or ''. */
export function setupOf(goalText) {
  for (const line of String(goalText ?? '').split(/\r?\n/)) {
    const m = /^\s*Setup:\s*`?([^`]+?)`?\s*$/.exec(line);
    if (m) return m[1];
  }
  return '';
}

/** One stream-json line into the run's counts: turns, responses, tokens by model, subagents, the result, and what pays for it
 * when that is not the plan (job wk1: `r.paid`, and `r.credits` for usage credits near the plan's limit). Never its text. */
export function countLine(r, line) {
  let e;
  try { e = JSON.parse(line); } catch { return; }
  if (!e || typeof e !== 'object') return;
  const num = (x) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Number(x) : 0);
  if (e.type === 'assistant' && e.message && typeof e.message === 'object') {
    const id = String(e.message.id ?? '');
    const model = String(e.message.model ?? '');
    if (!id || model === '<synthetic>') return;
    const main = !e.parent_tool_use_id;
    if (main) r.turnIds.add(id);
    const u = e.message.usage || {};
    const was = r.messages.get(id) || { model: SAFE_VALUE.test(model) ? model : 'other', input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    // The pilot's counting (pilot/measure.mjs): one row per message id, the largest of each kept.
    was.input = Math.max(was.input, num(u.input_tokens));
    was.cacheRead = Math.max(was.cacheRead, num(u.cache_read_input_tokens));
    was.cacheWrite = Math.max(was.cacheWrite, num(u.cache_creation_input_tokens));
    was.output = Math.max(was.output, num(u.output_tokens));
    r.messages.set(id, was);
    if (main && Array.isArray(e.message.content)) {
      for (const c of e.message.content) if (c?.type === 'tool_use' && (c.name === 'Task' || c.name === 'Agent')) r.agentUses.add(String(c.id ?? r.agentUses.size));
    }
  } else if (e.type === 'system') {
    r.paid = paidInInit(e) || r.paid;
  } else if (e.type === 'rate_limit_event') {
    const c = creditsIn(e);
    if (c.says && (c.says === 'paying' || r.credits?.says !== 'paying')) r.credits = c;   // that credits pay is never overwritten before it is told
    if (c.says === 'paying') r.paid = 'usage credit';
  } else if (e.type === 'result') {
    const subtype = String(e.subtype ?? '');
    r.result = { subtype: SAFE_VALUE.test(subtype) ? subtype : 'other', turns: num(e.num_turns), durationMs: num(e.duration_ms), isError: e.is_error === true };
  }
}

/** The gate's job log (.aisle-job.log, cl4) → { denies: { rule: n }, starts, subagentStarts }. */
export function gateLogCounts(text) {
  const denies = {};
  let starts = 0, subagentStarts = 0;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e?.ev === 'deny') { const k = SAFE_VALUE.test(String(e.rule ?? '')) ? String(e.rule) : 'other'; denies[k] = (denies[k] || 0) + 1; }
    else if (e?.ev === 'start') starts++;
    else if (e?.ev === 'subagent-start') subagentStarts++;
  }
  return { denies, starts, subagentStarts };
}

const round1 = (n) => Math.round(n * 10) / 10;
const iso = (ms) => new Date(ms).toISOString();
const hhmmZ = (ms) => iso(ms).slice(11, 16) + 'Z';
/**
 * A run's Running: line, at its start and every 10 minutes (D113 (2)). Job cl6e: the AIsle server knows a post that is
 * only such lines (engine/aisle/watch.mjs onlyRunning, held to this form by test/cl6e-running-wakes.test.mjs), and it
 * wakes none of the person's other computers nor counts toward their 48 wakes; it stays in the room, for aroundYou.
 */
export const runningLine = (job, machine, ms) => `Running: ${job} ${machine} ${hhmmZ(ms)}`;
/** The first Running: line of a run started with --pay-by-key (job wk1). Longer than the form that wakes nobody, so the
 * person's other chats see it once. */
export const paidRunningLine = (job, machine, ms) => `${runningLine(job, machine, ms)} paid by use as chosen with ${PAY_BY_KEY}`;

/** Around you: the other jobs the room shows running in the last 20 minutes (their Running: lines), as job@machine. */
export function aroundYou(lines, now, job) {
  return [...new Set((lines || []).filter((c) => c.word === 'Running' && c.machine && JOB_ID.test(c.job) && now - c.at < 20 * MIN && c.job !== job).map((c) => `${c.job}@${c.machine}`))];
}
const localHHMM = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** The runs JSON (part2 §5a) of a run: numbers, ids and times only; the arm only in the local copy (T3). */
export function runsRecord(r, { withArm = false } = {}) {
  const tokens = {};
  for (const m of r.messages.values()) {
    const t = (tokens[m.model] ||= { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 });
    t.input += m.input; t.cacheRead += m.cacheRead; t.cacheWrite += m.cacheWrite; t.output += m.output;
  }
  const rec = {
    v: 1, job: r.job, try: r.try, machine: r.machine, model: r.model, branch: r.branch, base: r.base,
    claimSeq: r.claimSeq ?? null, claimAt: r.claimAt ? iso(r.claimAt) : null,
    start: r.startedAt ? iso(r.startedAt) : null, end: r.endedAt ? iso(r.endedAt) : null,
    minutes: round1((r.ran || 0) / MIN), wallMinutes: r.startedAt && r.endedAt ? round1((r.endedAt - r.startedAt) / MIN) : 0,
    turns: r.result?.turns || r.turnIds.size, responses: r.messages.size, subagents: r.agentUses.size,
    tokens, caps: r.caps ? { turns: r.caps.turns, minutes: r.caps.minutes } : null,
    ended: r.ended, exit: Number.isInteger(r.exitCode) ? r.exitCode : null, signal: r.signal && SAFE_VALUE.test(r.signal) ? r.signal : null,
    saves: r.saves || 0, secretHeld: r.secretHeld || 0, outside: r.outside ?? null,
    ...(r.envStep ? { envStep: r.envStep } : {}),
    // Job cl6b: how many times a foreman started again took this run over (its turns after that are not counted).
    ...(r.adopted ? { adopted: r.adopted } : {}),
    ...(r.gateLog ? { denies: r.gateLog.denies, starts: r.gateLog.starts, subagentStarts: r.gateLog.subagentStarts } : {}),
  };
  if (r.result) rec.durationMs = r.result.durationMs;
  if (withArm) rec.arm = r.chain;
  return rec;
}

// ---- 2. The room, as files (T16: the machine's listening chat posts the lines and saves the room) ------------------

/** A saved tool result ([{ type: 'text', text }]) → its text; anything else as it is. */
function roomText(raw) {
  try {
    const j = JSON.parse(raw);
    if (Array.isArray(j) && j.length && j.every((x) => x?.type === 'text' && typeof x.text === 'string')) return j.map((x) => x.text).join('\n');
  } catch { /* text */ }
  return raw;
}

/**
 * A header's author as read_chat writes it → the name alone: no "(agent)", no "[role: …]", no "[you]" or "[your user]"
 * (the room marks the owner's own messages so in the owner's chat, job cl6b: "Ofir [your user]" is Ofir's Send:), unquoted.
 */
export function authorName(s) {
  let a = String(s ?? '').trim().replace(/(?: \[role: [^\]]*\])?(?: \[you\]| \[your user\])?$/, '');
  for (let again = true; again;) {
    again = false;
    for (const x of [' (agent)', ' (person)', ' (deleted account)', ' (no longer in this room)']) if (a.endsWith(x)) { a = a.slice(0, -x.length); again = true; }
  }
  if (/^".*"$/.test(a)) { try { const u = JSON.parse(a); if (typeof u === 'string') a = u; } catch { /* as written */ } }
  return a;
}

/**
 * The room file → its messages (job.mjs roomMessages), each from read_chat's text also marked agent: true when its
 * header says "(agent)", and own: true when it says "[your user]", which roomMessages drops: a Send: counts only from
 * this computer's own person; its author is the name alone.
 * The file the plugin keeps (hooks/foreman-outbox.mjs: { v, through, from, messages }) gives `through` on the array: the
 * #seq up to which it holds the room whole (null: no stretch yet), and `from`, the #seq that stretch starts at (job
 * cl6c). Any other form has neither, and is taken as whole.
 */
export function readRoomFile(raw, roomMessages) {
  const text = roomText(String(raw ?? ''));
  const messages = roomMessages(text);
  let j;
  let json = true;
  try { j = JSON.parse(text); } catch { json = false; }
  if (json) {
    if (j && typeof j === 'object' && !Array.isArray(j) && 'through' in j) {
      messages.through = Number.isInteger(j.through) ? j.through : null;
      messages.from = Number.isInteger(j.from) ? j.from : null;
    }
    return messages;
  }
  const agents = new Set(), own = new Set();
  for (const line of text.split(/\r?\n/)) {
    const h = /^#(\d+) (.*) · \d{4}-\d{2}-\d{2} \d{2}:\d{2}Z:\s*$/.exec(line);
    if (h && /\(agent\)(?:\s*\[[^\]]*\])*\s*$/.test(h[2])) agents.add(Number(h[1]));
    if (h && h[2].endsWith(' [your user]')) own.add(Number(h[1]));
  }
  return messages.map((m) => ({ ...m, author: authorName(m.author), ...(agents.has(Number(m.seq)) ? { agent: true } : {}), ...(own.has(Number(m.seq)) ? { own: true } : {}) }));
}

/**
 * Job cl6c: the time from which the room read holds every message, so every Claim: before it was posted then or earlier:
 * -Infinity when it holds the room from #1, or says nothing of it (a file of another form is taken as whole); the time
 * of its first message from `from` on; Infinity when that is not known (no stretch, no `from`, no message with a time).
 */
export function wholeSince(messages) {
  if (messages?.through === undefined) return -Infinity;
  if (!Number.isInteger(messages.through) || !Number.isInteger(messages.from)) return Infinity;
  if (messages.from <= 1) return -Infinity;
  let first = null;
  for (const m of messages) if (Number(m?.seq) >= messages.from && (!first || Number(m.seq) < Number(first.seq))) first = m;
  const at = Date.parse(first?.createdAt ?? first?.at ?? '');
  return Number.isFinite(at) ? at : Infinity;
}

/**
 * A file's step `run`, tried again for up to a second while another program holds the file (a virus scanner, a backup: EBUSY,
 * EPERM or EACCES on Windows), then as it fails.
 */
export function whileHeld(run) {
  for (let i = 0; ; i++) {
    try { return run(); } catch (e) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(e?.code) || i >= 20) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/**
 * One line added to a file of lines, on a line of its own also when a stop or a full disk tore the one before it: the two
 * stood on one line, and neither was ever read (a Done: that never reached the room, mission bugs, 2026-12-23).
 */
export function appendLine(file, line) {
  whileHeld(() => {
    let torn = false;
    try { const b = readFileSync(file); torn = b.length > 0 && b.at(-1) !== 10; } catch (e) { if (e?.code !== 'ENOENT') throw e; }
    appendFileSync(file, `${torn ? '\n' : ''}${line}\n`);
  });
}

/**
 * The real room: read the file the listening chat saves (none yet: an empty room with no stretch held, so the Slots:
 * line still goes out and the chat is woken to read); post by appending to the outbox and printing "post: <line>".
 * has(text): whether a line is in the outbox already (a Done: is posted once across a restart).
 */
export function fileRoom({ roomFile, outbox, roomMessages, clock = { now: () => Date.now() }, print = (t) => process.stdout.write(`${t}\n`) }) {
  return {
    read() {
      let raw;
      try { raw = readFileSync(roomFile, 'utf8'); } catch (e) {
        if (e?.code !== 'ENOENT') throw e;
        const none = [];
        none.through = null;
        return none;
      }
      return readRoomFile(raw, roomMessages);
    },
    post(text) {
      mkdirSync(dirname(outbox), { recursive: true });
      appendLine(outbox, JSON.stringify({ at: iso(clock.now()), text }));
      print(`post: ${text}`);
    },
    has(text) {
      let all = '';
      try { all = whileHeld(() => readFileSync(outbox, 'utf8')); } catch (e) { if (e?.code === 'ENOENT') return false; throw e; }
      return all.split('\n').some((l) => { try { return JSON.parse(l).text === text; } catch { return false; } });
    },
  };
}

// ---- 3. Processes and git ----------------------------------------------------------------------------------------------

/** A command → { code, out, err }; never throws. */
export function sh(cmd, args, { cwd, env, timeout = 120_000, shell = false } = {}) {
  return new Promise((done) => {
    execFile(cmd, args, { cwd, env, timeout, shell, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'utf8' }, (e, out, err) => {
      done({ code: e ? (Number.isInteger(e.code) ? e.code : 1) : 0, out: String(out ?? ''), err: String(err ?? '') });
    });
  });
}

/** Starts a worker: its argv in `cwd` with `env`, `input` on stdin. → the child (its pid is recorded by the caller). */
export function spawnWorker({ argv, cwd, env, input }) {
  const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32' });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  return child;
}

/** Whether a pid is alive. */
export function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

/**
 * A process's command line and start time → { argv } or { cmd }, and at (ms), or null when it is gone or cannot be read:
 * Win32_Process on Windows, /proc on Linux (clock ticks of 1/100 s), ps on macOS. Used only for a worker this foreman did
 * not start itself (job cl6b's restart), before anything is done to its pid.
 */
export async function procInfo(pid, { platform = process.platform } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (platform === 'win32') {
    const ps = `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { [Console]::Out.Write((@{ cmd = [string]$p.CommandLine; at = $p.CreationDate.ToUniversalTime().ToString('o') } | ConvertTo-Json -Compress)) }`;
    const r = await sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 60_000 });
    try {
      const j = JSON.parse(r.out);
      const at = Date.parse(String(j.at).replace(/(\.\d{3})\d+/, '$1'));
      return Number.isFinite(at) ? { cmd: String(j.cmd ?? ''), at } : null;
    } catch { return null; }
  }
  if (platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      const boot = Number(/^btime (\d+)/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1]);
      const argv = readFileSync(`/proc/${pid}/cmdline`).toString('utf8').split('\0');
      if (argv.at(-1) === '') argv.pop();
      return Number.isFinite(ticks) && Number.isFinite(boot) ? { argv, at: (boot + ticks / 100) * 1000 } : null;
    } catch { return null; }
  }
  const r = await sh('ps', ['-o', 'lstart=', '-o', 'args=', '-p', String(pid)], { timeout: 30_000 });
  const m = /^\s*(\w{3} \w{3}\s+\d+ \d\d:\d\d:\d\d \d{4})\s+(.*)$/.exec(r.out.trim());
  const at = m ? Date.parse(m[1]) : NaN;
  return m && Number.isFinite(at) ? { cmd: m[2], at } : null;
}

/**
 * Whether a process (procInfo) is the worker recorded at its spawn ({ argv, at }): it started within PROC_SLACK_MS of the
 * spawn, and its command line ends with the recorded arguments, after a program of the recorded name (a script run
 * through its interpreter, `node .../claude -p ...`, has one word more in front). Anything unread is no match.
 */
export function sameProcess(info, rec, { platform = process.platform } = {}) {
  if (!info || !rec || !Array.isArray(rec.argv) || !rec.argv.length || !Number.isFinite(rec.at) || !Number.isFinite(info.at)) return false;
  if (Math.abs(info.at - rec.at) > PROC_SLACK_MS) return false;
  const have = Array.isArray(info.argv) ? info.argv.map(String) : words(info.cmd);
  const want = rec.argv.map(String);
  const eq = (a, b) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const args = want.slice(1);
  if (have.length < want.length) return false;
  const tail = have.slice(have.length - args.length);
  if (!args.every((a, i) => eq(a, tail[i]))) return false;
  const prog = (s) => basename(String(s).replace(/\\/g, '/')).replace(/\.(exe|cmd|bat|js|mjs|cjs)$/i, '').toLowerCase();
  return have.slice(0, have.length - args.length).some((w) => prog(w) === prog(want[0]));
}

/** Ends the recorded pid and what it started: taskkill /T on Windows; the process group on Linux and macOS (detached). */
export async function killTree(pid, { hard = false } = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform === 'win32') {
    const r = await sh('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 30_000 });
    return r.code === 0;
  }
  try { process.kill(-pid, hard ? 'SIGKILL' : 'SIGTERM'); return true; } catch {
    try { process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM'); return true; } catch { return false; }
  }
}

/** This foreman's own folder: aisle-foreman/<machine> in the clone's git folder (a worktree's .git is a file), never committed. */
export function stateDirOf(repo, machine) {
  let common = '';
  try { common = execFileSync('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { common = ''; }
  return join(common || join(repo, '.git'), 'aisle-foreman', String(machine).toLowerCase());
}

/** How many runs an earlier foreman left that are not over, by its runs.json. One that cannot be read may hold some: 1. */
export function leftRuns(state, machine) {
  let text;
  try { text = readFileSync(join(state, 'runs.json'), 'utf8'); } catch (e) { return e?.code === 'ENOENT' ? 0 : 1; }
  try {
    const s = JSON.parse(text);
    return String(s?.machine) === String(machine).toLowerCase() && Array.isArray(s.runs) ? s.runs.filter((r) => r && r.state !== 'done').length : 0;
  } catch { return 1; }
}

/** The project's own machinery (tools/job.mjs and the engine), loaded from the clone, so the plugin carries no copy. */
export async function loadTools(repo) {
  const at = (p) => pathToFileURL(join(repo, p)).href;
  for (const p of ['tools/job.mjs', 'tools/plan-load.mjs', 'engine/aisle/plan.mjs', 'engine/aisle/states.mjs']) {
    if (!existsSync(join(repo, p))) throw new Error(`${repo} has no ${p}: the foreman runs in a project with AIsle's job tool`);
  }
  const [job, planLoad, plan, states] = await Promise.all([import(at('tools/job.mjs')), import(at('tools/plan-load.mjs')), import(at('engine/aisle/plan.mjs')), import(at('engine/aisle/states.mjs'))]);
  return { job, planFrom: planLoad.planFrom, parsePlan: plan.parsePlan, checkText: plan.checkText, jobStates: states.jobStates };
}

// ---- 4. The foreman ------------------------------------------------------------------------------------------------------

/** What runs.json keeps of a run, so a foreman started again can adopt it (job cl6b). Local only: never committed. */
const KEPT = ['job', 'chain', 'source', 'model', 'try', 'state', 'pid', 'proc', 'branch', 'dir', 'base', 'startedAt', 'postedAt', 'seqBefore',
  'claimSeq', 'claimAt', 'ran', 'lastRunningAt', 'changedAt', 'saves', 'secretHeld', 'unsaved', 'savedPart', 'ended', 'endedAt', 'envStep', 'killAt', 'pushFrom',
  'pushTries', 'nextPushAt', 'doneLine', 'adopted', 'exitCode', 'signal', 'caps', 'result', 'outside'];

/**
 * One foreman. Everything outside is injectable for tests: room ({ read, post, has? }), clock ({ now }), worker (an argv
 * array for every job, or null for claude -p), spawn, procInfo. → { tick, runs, settled, stop, posts }.
 */
export function createForeman(opts) {
  const {
    machine, repo, room, tools, clock = { now: () => Date.now() }, slots = 3, remote = 'origin', owner = '', self = false,
    hours = null, setup = null, worker = null, data = '', projectName = '', roomName = '', spawn: spawnIt = spawnWorker,
    lockLeftMs = 10_000, noSaveMinutes = NO_SAVE_MINUTES, runningMinutes = RUNNING_MINUTES, tickSeconds = TICK_SECONDS, log = () => {},
    env = process.env, procInfo: procOf = procInfo, payByKey = false, whoPays: askWhoPays = whoPays,
  } = opts;
  if (!MACHINE.test(String(machine || ''))) throw new Error(`--machine is letters, digits, ".", "_" and "-", at most 32, not "${String(machine).slice(0, 40)}"`);
  if (!room || typeof room.read !== 'function' || typeof room.post !== 'function') throw new Error('the foreman needs a room to read and post to');
  const me = String(machine).toLowerCase();
  const worktrees = resolve(opts.worktrees || join(repo, '.claude', 'worktrees'));
  const state = resolve(opts.state || stateDirOf(repo, me));
  let base = opts.base || null;
  const runs = [];
  let waiting = null; // the runs of an earlier foreman that recover() has not come to yet, as runs.json had them; null: not read
  const mine = [];
  let busy = false, stopping = false, lastTick = null, planAt = -Infinity, cache = null, slotsSaid = false, recovered = false;
  const said = new Set();
  const batch = { key: null, ran: 0 };
  const exits = new Map();
  const letGo = new Map();   // run → ends the wait for what its worker left behind, once the worker itself has ended (job wk4)

  const git = (args, cwd = repo, o = {}) => sh('git', args, { cwd, env: o.env || env, timeout: o.timeout || 120_000 });
  const note = (t) => { if (!said.has(t)) { said.add(t); log(t); } };
  const post = async (text) => { await room.post(text); };
  /**
   * One run's step. What fails in it (a file another program holds, a disk full for a moment) is said, and tried again at the
   * next look, while the other runs go on. One such failure ended the whole foreman, and its workers ran on with no limits,
   * no save from outside and no push until a person started it again (mission bugs, 2026-12-23).
   */
  const step = async (r, what) => { try { await what(); } catch (e) { note(`${r.job}: ${String(e?.message || e).slice(0, 160)}; tried again at the next look`); } };
  /** A run's last line, posted once: `unsaid` until the outbox has it, so the next look posts one that could not be written. */
  const say = async (r) => { r.unsaid = true; await post(r.doneLine); r.unsaid = false; };
  // Who pays (job wk1): the worker's own environment without the variables that pay by use, and what Claude Code says in
  // `dir`. A --worker command that is another program loses its keys too, and cannot be asked. `whoPays` is an option so
  // that a test never asks the computer's own Claude Code.
  const program = worker ? (Array.isArray(worker) ? worker : words(worker))[0] : 'claude';
  const asked = !payByKey && isClaude(program);
  const { env: workerEnv, took } = payByKey ? { env, took: [] } : planEnv(env, { own: !isClaude(program) });
  const payer = (dir) => (asked ? askWhoPays({ exe: program, cwd: dir, env: workerEnv, took }) : { ok: true });
  // Who has a plan and, say, a company's gateway set finds here why the workers go past it. On the screen alone: names, no values.
  if (took.length) note(`left out of the workers' environment, as each can bill by use or pick another model: ${took.join(', ')}`);
  const saidInRoom = new Set();
  /** What the plan does not pay for, said on the foreman's screen, and once in the room: at night nobody looks at the screen. */
  const sayPaid = async (text) => { note(text); if (!saidInRoom.has(text)) { saidInRoom.add(text); await post(`Foreman ${me}: ${text}`); } };
  // While usage credits would pay in the place of the plan: when its limit starts anew, of which sign-in that was said (who-pays.mjs
  // `login`, '' when it is not known; both kept in runs.json), and when it was last asked who is signed in.
  let creditsUntil = -Infinity, creditsLogin = '', creditsAsked = -Infinity;
  /** One sign-in, also where Claude Code writes its date anew with a new token: nobody says that it stays the same to the second. */
  const sameLogin = (a, b) => a === b || Math.abs(Date.parse(a) - Date.parse(b)) < 10 * MIN;
  /** Would usage credits pay for a worker of this sign-in now? Yes as well while it is not known whose limit was passed. */
  const creditsHold = (now, login) => now < creditsUntil && (!creditsLogin || !login || sameLogin(login, creditsLogin));
  /** What a run's own lines said of usage credits (job wk1), told once for each limit. Paying: its run is ended already. */
  async function credits(r, now) {
    const c = r.credits;
    if (!c || payByKey) return;
    r.credits = null;
    // No time given: looked at again in an hour. One that is over already (a clock that is ahead): in ten minutes, not at once.
    const until = Math.max(c.until ?? now + 60 * MIN, now + 10 * MIN);
    const when = `${iso(until).slice(0, 16).replace('T', ' ')}Z`;
    if (c.says === 'near') return sayPaid(creditsNear(when));
    creditsUntil = sameLogin(r.login, creditsLogin) ? Math.max(creditsUntil, until) : until;
    creditsLogin = r.login || '';
    return sayPaid(creditsPay(when, Boolean(creditsLogin)));
  }
  const active = (r) => ['pending', 'starting', 'running', 'killing'].includes(r.state);
  const live = (...s) => runs.filter((r) => s.includes(r.state));
  /** How long a Claim: stays open with no end (job.mjs's CLAIM_HOURS, the rule openClaim and takeable read). */
  const claimHours = () => tools.job.CLAIM_HOURS ?? 2;
  /** Job cl6c: whether the room read starts too late to show every open Claim: (wholeSince less than CLAIM_HOURS ago). */
  const blind = (messages, now) => now - wholeSince(messages) < claimHours() * 3_600_000;
  /** Why nothing is claimed on this read (the tick's note, and the dry run's too: round 2), or '' when it may claim. */
  const holdBack = (messages, now) => {
    if (messages.through === null) return 'the room file holds no stretch of the room yet: nothing is claimed until the listening chat has read it';
    if (blind(messages, now)) return `the room file holds the room whole from #${messages.from ?? '?'} on, less than the ${claimHours()} hours a Claim: stays open: nothing is claimed or decided until it holds them (a read further back, or time)`;
    return '';
  };

  async function baseBranch() {
    if (base) return base;
    const h = await git(['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
    if (h.code === 0 && h.out.trim()) base = h.out.trim().slice(remote.length + 1);
    else base = (await git(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/master`])).code === 0 ? 'master' : 'main';
    return base;
  }
  const show = async (path) => { const r = await git(['show', `${remote}/${await baseBranch()}:${path}`]); return r.code === 0 ? r.out : null; };

  /** The plan, gate, draw and goal at <remote>/<base>, fetched at most every PLAN_FETCH_MINUTES. */
  async function project(now) {
    if (cache && now - planAt < PLAN_FETCH_MINUTES * MIN) return cache;
    const b = await baseBranch();
    const f = await git(['fetch', '--quiet', remote, b]);
    if (f.code !== 0 && cache) return cache;
    const [plan, done, gate, draw, goal] = await Promise.all([show(PLAN_FILE), show(DONE_FILE), show(GATE_FILE), show(DRAW_FILE), show(GOAL_FILE)]);
    if (plan === null) throw new Error(`no ${PLAN_FILE} on ${remote}/${b}`);
    const text = tools.planFrom((p) => (p === PLAN_FILE ? plan : p === DONE_FILE ? done : null), PLAN_FILE).text;
    cache = { plan: tools.parsePlan(text), gate: parseGate(gate ?? ''), draw: draw === null ? null : drawnJobs(draw), setup: setup ?? setupOf(goal) };
    planAt = now;
    return cache;
  }

  /** Running time: the time between ticks, but a gap past SLEEP_GAP_MINUTES (a sleep) counts as one tick. */
  function advance(now) {
    const d = lastTick === null ? 0 : Math.max(0, now - lastTick);
    lastTick = now;
    const counted = d > SLEEP_GAP_MINUTES * MIN ? tickSeconds * 1000 : d;
    for (const r of live('running')) r.ran += counted;
    // A sleep is no time without work either, while the claim is still this machine's (a longer one ends the run, by design:
    // another may have taken the job). A laptop closed for 45 minutes killed its running jobs as it woke ("min no save").
    if (d > SLEEP_GAP_MINUTES * MIN && d < claimHours() * 60 * MIN) for (const r of live('running')) r.changedAt += d - counted;
    if (runs.some(active)) batch.ran += counted;
    else { batch.key = null; batch.ran = 0; }
  }

  /** A worktree's sign of life: HEAD, its status, and each changed file's time and size. */
  // No look takes git's lock (--no-optional-locks): a foreman killed in that moment left it behind, and nothing could be saved after it.
  async function fingerprint(dir) {
    const [h, s] = await Promise.all([git(['rev-parse', 'HEAD'], dir), git(['--no-optional-locks', 'status', '--porcelain=v1', '-uall'], dir)]);
    const hash = createHash('sha1').update(h.out).update(s.out);
    for (const line of s.out.split(/\r?\n/).filter(Boolean).slice(0, 300)) {
      const p = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop();
      try { const st = statSync(join(dir, p)); hash.update(`${p}\0${st.mtimeMs}\0${st.size}\n`); } catch { hash.update(`${p}\0gone\n`); }
    }
    return hash.digest('hex');
  }

  /** Paths outside the job's worktree that changed: the clone's status and new folders beside it (T10). */
  async function outsideNow() {
    const s = await git(['--no-optional-locks', 'status', '--porcelain=v1'], repo);
    const wt = relative(repo, worktrees).split(/[\\/]/).join('/');
    const paths = s.out.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3)).filter((p) => !(wt && !wt.startsWith('..') && (p === `${wt}/` || p.startsWith(`${wt}/`) || `${wt}/`.startsWith(p))));
    let beside = [];
    try { beside = readdirSync(dirname(repo)); } catch { beside = []; }
    return new Set([...paths.map((p) => `in:${p}`), ...beside.map((n) => `by:${n}`)]);
  }

  /** The identity for the foreman's commits: git's own, else the base commit's author (no address is made up here). */
  async function identity(dir) {
    if ((await git(['var', 'GIT_COMMITTER_IDENT'], dir)).code === 0) return {};
    const a = await git(['log', '-1', '--format=%an%x00%ae', `${remote}/${await baseBranch()}`], dir);
    const [name = 'AIsle foreman', email = ''] = a.out.trim().split('\0');
    return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  }

  /**
   * A git that was ended in the middle (the foreman killed, a power cut, its own time limit) leaves its lock, and each later one in that
   * folder fails. Its worker is gone, so a lock that lies there unchanged for ten seconds is nobody's: it is taken away. → try again?
   */
  async function dropLeftLock(r) {
    const lock = (await git(['rev-parse', '--path-format=absolute', '--git-path', 'index.lock'], r.dir)).out.trim();
    const seen = () => { try { const s = statSync(lock); return `${s.ino} ${s.mtimeMs} ${s.size}`; } catch { return ''; } };
    const was = lock ? seen() : '';
    if (!was) return false;
    await new Promise((d) => setTimeout(d, lockLeftMs));
    if (seen() === was) {
      try { unlinkSync(lock); } catch { return false; }
      note(`${r.job}: a git lock that was left behind in its folder is taken away`);
    }
    return true;
  }

  /**
   * A folder with a git of its own and a commit in it (something the worker cloned) goes to the branch as that commit's number alone,
   * and git only warns of it: its files are on this disk and nowhere else. A submodule the project names is none. → words, or ''
   */
  async function pointerAlone(r) {
    const raw = (await git(['diff', '--cached', '--raw', '-z', `${remote}/${r.base || await baseBranch()}`], r.dir)).out.split('\0');
    const added = raw.flatMap((x, i) => (/^:(?!160000)\d{6} 160000 /.test(x) ? [raw[i + 1]] : []));
    if (!added.length) return '';
    const known = (await git(['config', '-f', '.gitmodules', '--get-regexp', '\\.path$'], r.dir)).out.split(/\r?\n/).map((l) => l.replace(/^\S+ /, ''));
    const own = added.find((p) => !known.includes(p));
    return own ? `${own} has a git of its own, so its files are on this disk alone` : '';
  }

  /**
   * Commits what is on disk in the run's worktree (never .aisle-job or its kin), after the secret scan; `last`: at the run's end. What
   * could not be saved is said, here and in the run's last line (r.unsaved): the push and the Done: went out as if all were saved.
   * One thing git cannot take in (a file another program holds, a folder with a git of its own and no commit in it yet) keeps
   * nothing else from the branch: the rest is saved, and the last line says that not all is (r.savedPart).
   */
  async function save(r, subject, trailer, { last = false } = {}) {
    if (!r.dir || !existsSync(r.dir)) return;
    const failed = (why, part = false) => {
      // git's reason, not the first thing it says: on Windows a line about each file's line ends comes before it.
      const lines = String(why).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const say = (lines.find((l) => /^(error|fatal):/.test(l)) ?? lines.find((l) => !/^(warning|hint):/.test(l)) ?? 'git gave no reason').slice(0, 200);
      if (say !== r.unsaved || part !== r.savedPart) note(`${r.job}: ${part ? 'not all of ' : ''}what is on disk in ${r.dir} could ${part ? '' : 'not '}be saved: ${say}`);
      r.unsaved = say;
      r.savedPart = part;
    };
    const saved = () => { r.unsaved = ''; r.savedPart = false; };
    // Not `add -- . ':(exclude).aisle-job'`: naming an ignored file exits 1. Everything, then the job's files back out.
    let add = await git(['add', '-A'], r.dir);
    if (add.code !== 0 && last && await dropLeftLock(r)) add = await git(['add', '-A'], r.dir);
    let left = '';
    if (add.code !== 0) {
      const rest = await git(['add', '-A', '--ignore-errors'], r.dir);
      if (rest.code > 1) return failed(add.err);
      if (rest.code) left = rest.err || add.err || 'git gave no reason';
    }
    await git(['rm', '-q', '--cached', '--ignore-unmatch', '--', JOB_FILE, `${JOB_FILE}.*`], r.dir);
    left ||= await pointerAlone(r);
    if ((await git(['diff', '--cached', '--quiet'], r.dir)).code === 0) return left ? failed(left, true) : saved();
    const diff = await git(['diff', '--cached'], r.dir);
    if (diffSecretHits(diff.out) > 0) {
      // D74: a secret scan before each commit. The change stays on disk, unstaged; the run's JSON counts the hold.
      await git(['reset', '-q'], r.dir);
      r.secretHeld = (r.secretHeld || 0) + 1;
      return failed('a line in it looks like a secret, so it stays on this disk alone');
    }
    const c = await git(['commit', '-q', '-m', `${subject}\n\nAIsle-Job: ${r.job}${trailer ? ` ${trailer}` : ''}`], r.dir, { env: { ...env, ...r.identity } });
    if (c.code !== 0) return failed(c.err || c.out);
    r.saves = (r.saves || 0) + 1;
    if (left) failed(left, true); else saved();
  }

  /** job.mjs in the run's worktree (take, release), in this process: the project's own machinery. */
  function jobTool(r, args) {
    const out = [], err = [];
    const code = tools.job.run([...args, '--root', r.dir], { cwd: r.dir, now: new Date(clock.now()), env, out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  }

  async function pickBranch(job) {
    for (let n = 1; n < 100; n++) {
      const name = n === 1 ? `${job}-work` : `${job}-work-${n}`;
      const taken = (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0
        || (await git(['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${name}`])).code === 0
        || existsSync(join(worktrees, name));
      if (!taken) return name;
    }
    throw new Error(`no free branch name for ${job}`);
  }

  /** The brief (part1a §2b step 4): the packet, the mission file, the checks, when to stop. Never sent to a room. */
  function briefOf(r, node, packet) {
    const parts = [packet.trim()];
    for (const p of [`aisle/briefs/${r.job}.md`, `aisle/missions/${r.job}.md`]) {
      const f = join(r.dir, p);
      if (existsSync(f)) { parts.push(`The mission file, ${p}:\n\n${readFileSync(f, 'utf8').trim()}`); break; }
    }
    const checks = (node?.checks || []).map((c) => `- ${tools.checkText(c)}`);
    if (checks.length) parts.push(`The Done when as checks (the overseer runs them on your branch):\n${checks.join('\n')}`);
    parts.push([
      `You work in this worktree on branch ${r.branch}, for job ${r.job} alone. Your caps: ${r.caps.turns} turns and ${r.caps.minutes} minutes;`,
      'at a cap the foreman ends the run and commits what is on disk as unfinished.',
      'When to stop: commit your work on this branch, write RESUME.md (what is done, what is left), then end.',
      'The foreman pushes the branch and posts Done: for you. Never push, never post to a room, never edit aisle/PLAN.md or .aisle-job.',
    ].join(' '));
    return `${parts.join('\n\n')}\n`;
  }

  /**
   * runs.json: every run not void or yielded, with what a foreman started again needs to adopt it (job cl6b), those recover()
   * has still to come to included: ending one takes minutes (its push), and a foreman stopped again in them forgot all the
   * others, their work never committed or pushed and no Done: ever posted (mission bugs, 2026-12-23). On disk before it takes
   * the old one's name (a power loss left zeros under it).
   */
  function saveState() {
    if (waiting === null) return;   // what an earlier foreman left is not read yet: never written over
    try {
      mkdirSync(state, { recursive: true });
      const list = runs.filter((r) => r.state !== 'void' && r.state !== 'yielded').slice(-200).map((r) => {
        const o = {};
        for (const k of KEPT) if (r[k] !== undefined) o[k] = r[k];
        return { ...o, turnIds: [...r.turnIds], messages: [...r.messages], agentUses: [...r.agentUses] };
      }).concat(waiting);
      const tmp = join(state, `runs.json.${process.pid}.tmp`);
      const fd = openSync(tmp, 'w');
      try { writeFileSync(fd, `${JSON.stringify({ v: 2, machine: me, pid: process.pid, ...(Number.isFinite(creditsUntil) ? { creditsUntil, creditsLogin } : {}), runs: list, mine: mine.slice(-200) }, null, 1)}\n`); fsyncSync(fd); } finally { closeSync(fd); }
      whileHeld(() => renameSync(tmp, join(state, 'runs.json')));
    } catch { /* the record is for a person; the run goes on */ }
  }

  /** A run as runs.json kept it. */
  function restored(s) {
    const r = { machine: me };
    for (const k of KEPT) if (s[k] !== undefined && s[k] !== null) r[k] = s[k];
    const list = (x) => (Array.isArray(x) ? x : []);
    r.turnIds = new Set(list(s.turnIds).map(String));
    r.messages = new Map(list(s.messages).filter((e) => Array.isArray(e) && e.length === 2 && e[1] && typeof e[1] === 'object'));
    r.agentUses = new Set(list(s.agentUses).map(String));
    r.ran = Number.isFinite(r.ran) ? r.ran : 0;
    r.fp = null; r.outBytes = 0; r.lastOut = 0;
    return r;
  }

  /** Whether the adopted run's pid is still the worker recorded at its spawn: its command line and its start time. */
  async function stillOurs(r) {
    if (!alive(r.pid)) return false;
    return sameProcess(await procOf(r.pid), r.proc);
  }

  /**
   * A foreman started again (job cl6b): adopt what runs.json holds. Nothing is started again: a pending claim waits on; a
   * live worker that is the one recorded is watched; one gone, or a pid now another process's, is ended "lost" (what is on
   * disk committed, pushed, Done: posted) and that pid is never touched; ending and pushing finish; a recorded Done: line
   * not in the outbox is posted. No runs.json is no run. One that cannot be read is not: held by another program, it is
   * tried again and then at the next look; damaged, it is put aside and said. It was taken for none and written over.
   * A look that stops on the way (the outbox cannot be read) goes on at the next with the runs still waiting.
   */
  async function recover(now) {
    if (waiting === null) {
      const file = join(state, 'runs.json');
      let text = null, saved = null;
      try { text = whileHeld(() => readFileSync(file, 'utf8')); } catch (e) { if (e?.code !== 'ENOENT') throw new Error(`runs.json, the runs an earlier foreman left, cannot be read (${e?.code || e?.message}): nothing starts until it can be`); }
      if (text !== null) {
        try { saved = JSON.parse(text); } catch {
          const aside = `${file}.unreadable-${now}`;
          whileHeld(() => renameSync(file, aside));
          log(`runs.json is damaged (a stop while it was written?): kept as ${basename(aside)}. The runs an earlier foreman left are not known: look in ${worktrees} for work not pushed`);
        }
      }
      if (!saved || String(saved.machine) !== me || !Array.isArray(saved.runs)) { waiting = []; recovered = true; return; }
      waiting = saved.runs;
      // Learned again it would cost a request that credits pay for (job wk1). Not where somebody chose to pay by use, and not when
      // it is not known of which sign-in it was said: then it is learned again, or who changed the account waited for the old one.
      if (!payByKey && saved.creditsLogin && Number(saved.creditsUntil) > now) { creditsUntil = Number(saved.creditsUntil); creditsLogin = String(saved.creditsLogin); }
      for (const m of Array.isArray(saved.mine) ? saved.mine : []) {
        if (m && JOB_ID.test(String(m.job)) && !mine.some((x) => x.job === m.job && x.at === m.at)) mine.push({ job: String(m.job), machine: me, at: String(m.at), back: m.back ? String(m.back) : null });
      }
    }
    while (waiting.length) {
      const s = waiting[0];
      if (!s || !JOB_ID.test(String(s.job)) || runs.some((x) => x.job === s.job && x.state !== 'done')) { waiting = waiting.slice(1); continue; }
      const r = restored(s);
      const posted = r.state === 'done' && (!r.doneLine || typeof room.has !== 'function' || await room.has(r.doneLine));
      waiting = waiting.slice(1);
      if (r.state === 'done') {
        if (posted) continue;
        log(`a restart: ${r.job}'s last line was not posted; posting it`);
        await step(r, () => say(r));
        if (r.unsaid) runs.push(r);   // kept only while its line is not out
        continue;
      }
      runs.push(r);
      if (r.dir && existsSync(r.dir)) {
        r.identity = await identity(r.dir);
        try { r.jobFile = readJob(readFileSync(join(r.dir, JOB_FILE), 'utf8')); } catch { r.jobFile = null; }
      }
      if (r.state === 'pending') { log(`a restart: the claim of ${r.job} waits on`); continue; }
      if (r.state === 'pushing') { r.nextPushAt = now; continue; }
      if (r.state === 'ending') { log(`a restart: ending ${r.job} again`); await step(r, () => end(r, now)); continue; }
      if (!['starting', 'running', 'killing'].includes(r.state)) continue;
      if (Number.isInteger(r.pid) && r.proc && await stillOurs(r)) {
        // The same worker, still at work: watched again. Its output went to the foreman before; the worktree is the sign of life.
        r.adopted = (r.adopted || 0) + 1;
        r.changedAt = now;
        if (r.state === 'killing') r.killReal = Date.now();
        else r.state = 'running';
        log(`a restart: adopted ${r.job}'s worker, pid ${r.pid}`);
        continue;
      }
      if (!Number.isInteger(r.pid)) { log(`a restart: ${r.job} had no worker yet; given back`); await step(r, () => envFail(r, 'start', now)); continue; }
      // Gone while no foreman watched, or the pid is another process's now: never touched; the run ends here.
      log(`a restart: ${r.job}'s worker, pid ${r.pid}, is gone or is not the one recorded; ending the run`);
      r.state = 'running';
      if (!r.ended) r.ended = 'lost';
      r.endedAt = now;
      r.exited = true;
      await step(r, () => end(r, now));
    }
    recovered = true;
    saveState();
  }

  // -- the claim ----------------------------------------------------------------------------------------------------------

  /** `whole`: the #seq up to which the room read holds every message (Infinity for a room that says nothing of it). */
  async function resolvePending(lines, now, whole = Infinity) {
    for (const r of live('pending')) {
      const seen = lines.filter((c) => c.word === 'Claim' && c.job === r.job && c.machine === me && (c.seq != null && r.seqBefore != null ? c.seq > r.seqBefore : c.at >= r.postedAt - MIN));
      // Job cl6b: the claim counts only once everything before it is held (another computer's earlier Claim: included).
      const ripe = seen.filter((c) => c.seq == null || c.seq <= whole);
      if (!ripe.length) {
        if (now - r.postedAt >= VOID_MINUTES * MIN) { r.state = 'void'; note(`claim of ${r.job} ${seen.length ? 'not read whole up to it' : 'not seen in the room'} in ${VOID_MINUTES} minutes: dropped`); }
        continue;
      }
      // The room is the lock: the earliest open Claim: of the job holds it (job.mjs openClaim, kg14).
      const holder = tools.job.openClaim(lines, r.job);
      if (holder && holder.machine === me) {
        r.claimSeq = holder.seq ?? null;
        r.claimAt = Number.isFinite(holder.at) ? holder.at : null;
        await step(r, async () => {
          try { await start(r, now); } catch (e) {
            // With its worker at work only the first Running: line is missing; with none the job goes back.
            if (r.state !== 'starting') throw e;
            log(`${r.job} could not be started (${String(e?.message || e).slice(0, 160)}); given back`);
            await envFail(r, 'start', now);
          }
        });
      } else {
        r.state = 'yielded';
        log(`yielded ${r.job} to ${holder ? holder.machine : 'nobody (its claim was closed)'}`);
      }
    }
  }

  async function claimMore(lines, messages, now, { dry = false } = {}) {
    const busyNow = runs.filter(active).length;
    const p = await project(now);
    const gateWorkers = p.gate.rules?.workers?.value ?? 3;
    const free = Math.min(slots, gateWorkers) - busyNow;
    if (free <= 0 || stopping) return [];
    // Usage credits would pay. That was said of one sign-in and another plan has a limit of its own, so with a job to claim it is
    // asked every 10 minutes who is signed in (the outside reader of 0.3.43: a change of account waited up to a week).
    const held = now < creditsUntil;
    const holds = () => { note(`nothing is claimed until ${iso(creditsUntil).slice(0, 16)}Z, when the plan's limit starts anew${creditsLogin ? ', or until another plan is signed in' : ''}: usage credits would pay`); return []; };
    if (held && (dry || now - creditsAsked < 10 * MIN)) return holds();
    const st = tools.jobStates(p.plan, { now: new Date(now) });
    const t = tools.job.takeable(p.plan, st, { claims: lines, mine, machine: me, now, maxHours: self ? hours : null });
    const ours = new Set(runs.filter((r) => active(r) || r.state === 'ending' || r.state === 'pushing').map((r) => r.job));
    // A job this foreman gave way on is the other machine's until its Stalled:, or for the hours a claim stays open, by this
    // clock alone. The room's times are the server's: with this clock 2 hours ahead every claim read as run out, its own of a
    // minute ago too, so it claimed the job, gave way and claimed it again, a post every other minute.
    for (const r of runs) {
      if (r.state === 'yielded' && now - r.postedAt < claimHours() * 60 * MIN && !lines.some((c) => c.word === 'Stalled' && c.job === r.job && (c.seq ?? 0) > (r.seqBefore ?? 0))) ours.add(r.job);
    }
    const cands = [];
    const send = sendOf(messages, owner);
    const named = sendOf(messages, owner, false);
    if (named && named.seq !== (send?.seq ?? null)) note(`the Send: of #${named.seq ?? '?'} is under ${owner}'s name, but the room does not mark it as this computer's own user's: not taken (if it is yours, post it once more: one read by an older plugin has no mark)`);
    if (send) {
      const sent = new Map(send.jobs.map((j) => [j.id, j.chain]));
      for (const id of t.ids) {
        if (!sent.has(id) || ours.has(id)) continue;
        if (p.draw && !p.draw.has(id)) { note(`${id} is sent but in no batch of ${DRAW_FILE}: not taken (part 3 §2a)`); continue; }
        cands.push({ id, chain: sent.get(id), source: 'send', batch: `send-${send.seq ?? send.at}` });
      }
    }
    if (self) for (const id of t.ids) if (!ours.has(id) && !cands.some((c) => c.id === id)) cands.push({ id, chain: 'every', source: 'self', batch: 'self' });
    const picked = [];
    let count = busyNow;
    for (const c of cands.slice(0, free)) {
      const node = p.plan.byId.get(c.id);
      let model;
      try { model = modelOf(node); } catch (e) { note(e.message); continue; }
      // The gate's foreman rules before a start (cl4: workers, hours per batch, dollars per batch, night).
      const g = foremanStart({ job: { id: c.id, limits: {} }, gate: p.gate, state: { running: count, batchHours: (batch.key === null || batch.key === c.batch ? batch.ran : 0) / 3_600_000, batchDollars: 0, localTime: localHHMM(now) } });
      if (g.decision === 'deny') { note(g.message); break; }
      // Job wk1: a job is claimed only while the plan pays, so none is claimed and given back for a sign-in.
      if (!dry && !picked.length) {
        const w = payer(repo);
        if (!w.ok) { await sayPaid(w.problem); break; }
        if (held) {
          creditsAsked = now;
          if (creditsHold(now, w.login)) return holds();
          creditsUntil = -Infinity;
          log('another plan is signed in: jobs are claimed again');
        }
      }
      picked.push(c);
      if (dry) continue;
      if (batch.key === null) { batch.key = c.batch; batch.ran = 0; }
      const seqs = messages.map((m) => Number(m?.seq)).filter(Number.isFinite);
      runs.push({ job: c.id, chain: c.chain, source: c.source, model, try: (Number(node?.tries) || 0) + 1, machine: me, state: 'pending', postedAt: now, seqBefore: seqs.length ? Math.max(...seqs) : null, ran: 0, turnIds: new Set(), messages: new Map(), agentUses: new Set() });
      count++;
      // Kept before the post, so a foreman stopped right after it still knows the claim is its own (job cl6b).
      saveState();
      await post(`Claim: ${c.id} ${me}${c.source === 'self' ? ' self' : ''}`);
    }
    return picked;
  }

  // -- a run ---------------------------------------------------------------------------------------------------------------

  async function envFail(r, step, now) {
    r.envStep = step;
    r.ended = 'env';
    r.endedAt = now;
    await end(r, now);
  }

  async function start(r, now) {
    r.state = 'starting';
    r.startedAt = now;
    saveState();
    const b = await baseBranch();
    r.base = b;
    if ((await git(['fetch', '--quiet', remote, b])).code !== 0) return envFail(r, 'fetch', now);
    r.branch = await pickBranch(r.job);
    if (r.branch === b || r.branch === 'master' || r.branch === 'main') throw new Error(`refusing branch ${r.branch}`);
    mkdirSync(worktrees, { recursive: true });
    const dir = join(worktrees, r.branch);
    const add = await git(['worktree', 'add', '--quiet', '--no-track', '-b', r.branch, dir, `${remote}/${b}`]);
    if (add.code !== 0) return envFail(r, 'worktree', now);
    r.dir = dir;
    r.identity = await identity(dir);
    const p = cache || await project(now);
    if (p.setup) {
      const s = await sh(p.setup, [], { cwd: dir, env, shell: true, timeout: 15 * MIN });
      if (s.code !== 0) return envFail(r, 'setup', now);
    }
    // Around you: the jobs the room shows running in the last 20 minutes (their Running: lines).
    const running = aroundYou(r.lines, now, r.job);
    const take = jobTool(r, ['take', r.job, '--machine', me, '--chain', r.chain, ...(projectName ? ['--project', projectName] : []), ...(roomName ? ['--room', roomName] : []), ...(running.length ? ['--running', running.join(',')] : [])]);
    if (take.code !== 0) return envFail(r, 'take', now);
    const jobText = readFileSync(join(dir, JOB_FILE), 'utf8');
    r.jobFile = readJob(jobText);
    r.caps = jobCaps(r.jobFile, p.gate);
    // Asked again in the worktree (job wk1): the base's own settings files, as this worker would read them.
    const w = payer(dir);
    if (!w.ok) { await sayPaid(w.problem); return envFail(r, 'the check of who pays', now); }
    r.login = w.login || '';
    // Claimed before another run passed the plan's limit, or while this folder was set up: it goes back, or its first request is one that
    // credits pay for.
    for (const x of live('running', 'killing')) await credits(x, now);
    if (creditsHold(now, r.login)) return envFail(r, 'the check of who pays', now);
    const node = p.plan.byId.get(r.job);
    const brief = briefOf(r, node, r.jobFile.packet);
    writeFileSync(join(dir, BRIEF_FILE), brief);
    r.outsideBefore = await outsideNow();
    const argv = worker ? (Array.isArray(worker) ? worker : words(worker)) : claudeArgs({ turns: r.caps.turns, model: r.model });
    // What the worker is, for a foreman started again (job cl6b): its command line and the moment it was spawned (real
    // time), so its pid is never taken for another process's.
    r.proc = { argv: argv.map(String), at: Date.now() };
    saveState();
    let child;
    try {
      child = spawnIt({ argv, cwd: dir, env: { ...workerEnv, ...r.identity, AISLE_JOB: r.job, AISLE_MACHINE: me }, input: brief });
    } catch { return envFail(r, 'spawn', now); }
    r.pid = child.pid;
    r.state = 'running';
    r.changedAt = now;
    r.fp = null;
    r.outBytes = 0;
    r.lastOut = 0;
    let rest = '', heard = 0;
    child.stdout?.on('data', (d) => {
      heard = Date.now();
      r.outBytes += d.length;
      rest += d.toString('utf8');
      if (rest.length > 8 * 1024 * 1024) rest = '';
      const parts = rest.split('\n');
      rest = parts.pop();
      for (const line of parts) countLine(r, line);
      if (payByKey) return;
      // Job wk1: something else than the plan pays, and nobody chose that: ended now, not at the next tick.
      if (r.paid && r.state === 'running') kill(r, 'key', clock.now()).catch(() => { /* the next tick's caps end it */ });
    });
    child.stderr?.on('data', (d) => { heard = Date.now(); r.outBytes += d.length; });
    exits.set(r, new Promise((done) => {
      const over = (code, signal) => { if (rest) countLine(r, rest); rest = ''; r.exited = true; r.exitCode = code; r.signal = signal; done(); };
      child.on('error', () => { r.exited = true; r.exitCode = r.exitCode ?? null; done(); });
      child.on('close', over);
      // The worker itself has ended: from now on its pid may be another program's, so killPid never uses it again. Something it
      // started can still hold its output open, and 'close' waits for that: until DRAIN_MS of silence, not for ever. The silence
      // is counted after what waits has been read (setImmediate), or a computer that slept would lose the last lines.
      child.on('exit', (code, signal) => {
        r.left = true;
        heard = Date.now();
        // What was left may talk for ever (a dev server's log): then a cap or a stop ends the wait through killPid.
        const hangUp = () => { if (r.exited) return; child.stdout?.destroy(); child.stderr?.destroy(); over(code, signal); };
        letGo.set(r, hangUp);
        const look = () => setTimeout(() => setImmediate(() => {
          if (r.exited) return;
          if (Date.now() - heard < DRAIN_MS) { look(); return; }
          hangUp();
        }), DRAIN_MS).unref();
        look();
      });
    }));
    mine.push({ job: r.job, machine: me, at: iso(now), back: null });
    saveState();
    await post(payByKey ? paidRunningLine(r.job, me, now) : runningLine(r.job, me, now));
    r.lastRunningAt = now;
  }

  /**
   * The kill, by the recorded pid. A worker this foreman spawned is its own child: until its exit the handle is held, so
   * the pid is its; after it the pid may be another program's (Windows gives one out again within minutes), so nothing is
   * killed, only what still holds its output is let go. An adopted one (job cl6b) is killed only while its command line and
   * start time are still the ones recorded, and otherwise taken as gone.
   */
  async function killPid(r, hard = false) {
    if (r.left && !r.exited) letGo.get(r)?.();
    if (r.left || r.exited) return false;
    if (r.adopted && !(await stillOurs(r))) { r.exited = true; return false; }
    return killTree(r.pid, { hard });
  }

  async function kill(r, why, now) {
    r.state = 'killing';
    // A worker that has ended by itself and said its result has finished: it keeps that, and this only ends the wait for what it
    // left. A result alone is not the end: a test suite that it started in the background can give it another turn.
    r.ended = r.left && r.result ? null : why;
    r.killAt = now;
    r.endedAt = now;
    r.killReal = Date.now();
    saveState();
    await killPid(r);
  }

  /** Whether the worker has ended: its exit seen, or for an adopted one (no exit event reaches this foreman) its pid gone. */
  function gone(r) {
    if (!r.exited && r.adopted && !alive(r.pid)) { r.exited = true; r.exitCode = r.exitCode ?? null; }
    return Boolean(r.exited);
  }

  async function watch(r, now) {
    if (r.state !== 'running' && r.state !== 'killing') return;   // a stop ended it while this look was busy with another run
    if (gone(r)) {
      // An adopted worker that ended by itself: its result line went to the foreman before, so it reads "exit" (exit: null).
      if (r.adopted && !r.ended) r.ended = 'exit';
      return end(r, now);
    }
    if (r.state === 'killing') {
      // Once more after the hard one: a worker that ended by it can have left a program that talks on, and only killPid lets go of that.
      if (Date.now() - r.killReal >= KILL_GRACE_MS && (!r.hardKilled || r.left)) { r.hardKilled = true; await killPid(r, true); }
      return;
    }
    // A sign of life: the worktree or the worker's output changed since the last tick. The first look only sets the mark.
    const fp = await fingerprint(r.dir);
    if (r.fp === null) { r.fp = fp; r.lastOut = r.outBytes; }
    else if (fp !== r.fp || r.outBytes !== r.lastOut) { r.fp = fp; r.lastOut = r.outBytes; r.changedAt = now; }
    // The gate's caps (cl4's foremanTick: turns per job, minutes per job); a deny ends the run.
    const g = foremanTick({ job: r.jobFile, gate: cache?.gate || null, state: { turns: r.turnIds.size, minutes: r.ran / MIN } });
    if (g.decision === 'deny') {
      // At the turn cap Claude Code's own --max-turns ends the run with its result line: one tick to do so first.
      if (g.rule === 'turns' && r.turnCapAt == null) { r.turnCapAt = now; return; }
      return kill(r, g.rule === 'turns' ? 'turns' : 'time', now);
    }
    if (now - r.changedAt >= noSaveMinutes * MIN) return kill(r, 'no-save', now);
    // A foreman stopped right after it started the worker kept no time of a Running: line: counted from the run's start (a
    // number less nothing is never 10 minutes, so an adopted run said nothing more and was never saved from outside).
    if (now - (r.lastRunningAt ?? r.startedAt) >= runningMinutes * MIN) {
      // An adopted worker's pid is checked again before each Running: it may have ended and the pid gone to another.
      if (r.adopted && !(await stillOurs(r))) { r.exited = true; return; }
      await post(runningLine(r.job, me, now));
      r.lastRunningAt = now;
      // Saving is driven from outside (revise.md T6): the worktree is committed every 10 minutes.
      // The foreman's own commit is not the worker's sign of life: the mark moves past it.
      await save(r, `${r.job}: saved from outside by the foreman (unfinished)`, '(unfinished)');
      r.fp = await fingerprint(r.dir);
    }
  }

  async function end(r, now) {
    r.state = 'ending';
    r.endedAt = r.endedAt ?? now;
    // It ended by itself, with its result, while it was being ended: the job is done, and not given back to be done a second time.
    if (r.exitCode === 0 && r.result?.subtype === 'success' && !r.result.isError) r.ended = 'result';
    if (!r.ended) r.ended = r.result ? (r.result.subtype === 'error_max_turns' ? 'turns' : 'result') : r.exitCode === 0 ? 'exit' : 'failed';
    if (r.ended === 'key') note(`${r.job}: ${r.paid || 'something else than the plan'} was paying for its worker, so it was ended and the job is given back`);
    // Its first line and its last can be read in one go: then it was over before it could be ended, and what paid is still said.
    else if (r.paid && !payByKey) note(`${r.job}: ${r.paid} was paying for its worker, which had ended by then`);
    const back = r.ended === 'no-save' || r.ended === 'env' || r.ended === 'key';
    saveState();
    if (r.dir && existsSync(r.dir)) {
      try { r.gateLog = gateLogCounts(readFileSync(join(r.dir, `${JOB_FILE}.log`), 'utf8')); } catch { r.gateLog = null; }
      if (r.outsideBefore) {
        const after = await outsideNow();
        r.outside = [...after].filter((x) => !r.outsideBefore.has(x)).length;
      }
      // The runs JSON before any verdict (part2 §5c), committed on the branch with no arm (T3); the arm stays here. One that
      // cannot be written, or a release that fails, is said, and never keeps the work from its commit, its push and its last line.
      try { writeRuns(r); } catch (e) { note(`${r.job}: its numbers could not be written (${e?.code || e?.message})`); }
      const killed = ['turns', 'time', 'no-save', 'stopped', 'lost', 'key'].includes(r.ended);
      await save(r, killed ? `${r.job}: what was on disk when the foreman ended the run (${r.ended}, unfinished)` : `${r.job}: the run's numbers (${RUNS_DIR}/${r.job}-${r.try}.json)`, killed ? '(unfinished)' : '', { last: true });
      if (existsSync(join(r.dir, JOB_FILE))) {
        try { jobTool(r, ['release', '--machine', me, ...(back ? ['--back'] : []), ...(data ? ['--data', data] : [])]); } catch (e) { note(`${r.job}: not released in its folder (${e?.code || e?.message})`); }
      }
    }
    // Given back, so this machine leaves it alone for the claim's 2 hours (job.mjs notNext), also when it never had a folder:
    // while its fetch or its worktree failed it was claimed and given back again and again, a post a minute.
    if (back) { const m = mine.find((x) => x.job === r.job && !x.back); if (m) m.back = iso(now); else mine.push({ job: r.job, machine: me, at: iso(now), back: iso(now) }); }
    r.pushFrom = now;
    r.pushTries = 0;
    await pushAndPost(r, now);
  }

  function writeRuns(r) {
    const rel = `${RUNS_DIR}/${r.job}-${r.try}.json`;
    const record = safeRecord(runsRecord(r));
    mkdirSync(join(r.dir, RUNS_DIR), { recursive: true });
    writeFileSync(join(r.dir, rel), `${JSON.stringify(record, null, 1)}\n`);
    try {
      mkdirSync(join(state, 'runs'), { recursive: true });
      writeFileSync(join(state, 'runs', `${r.job}-${r.try}.json`), `${JSON.stringify(runsRecord(r, { withArm: true }), null, 1)}\n`);
    } catch { /* the local copy is the keeper's later; the branch copy is written */ }
  }

  async function pushAndPost(r, now) {
    let pushed = false;
    const tree = Boolean(r.branch && r.dir && existsSync(r.dir) && r.branch !== r.base);
    if (tree) {
      const p = await git(['push', '--quiet', remote, `refs/heads/${r.branch}:refs/heads/${r.branch}`], r.dir);
      pushed = p.code === 0;
    }
    r.pushTries++;
    const minutes = Math.round((r.ran || 0) / MIN);
    if (!pushed && tree && now - r.pushFrom < PUSH_GIVE_UP_MINUTES * MIN) {
      // GitHub unreachable (part2 §3): kept local, tried again every 5 minutes for 2 hours.
      r.state = 'pushing';
      r.nextPushAt = now + PUSH_RETRY_MINUTES * MIN;
      return;
    }
    const c = r.dir ? await git(['rev-parse', '--short=8', 'HEAD'], r.dir) : { out: '' };
    const commit = c.out.trim() || 'none';
    // The line is kept with the run's "done" before it is posted (job cl6b): a foreman stopped between the two posts it
    // at its next start, and one stopped after posts nothing more, since the outbox has it.
    r.doneLine = r.ended === 'no-save' ? `Stalled: ${r.job} ${me} ${minutes} min no save`
      : r.ended === 'env' ? `Stalled: ${r.job} ${me} ${minutes} min ${r.envStep} failed`
        // The room's lines hold no bracket and no slash (foreman-outbox.mjs LINE_FORM): the key's name stays on this screen.
        : r.ended === 'key' ? `Stalled: ${r.job} ${me} ${minutes} min ended as ${String(r.paid || 'something else than the plan').replace(/ \(.*$/, '')} was paying`
          : `Done: ${r.job} ${commit} branch ${r.branch} ${minutes} min ended ${r.ended}${r.unsaved ? (r.savedPart ? ' saved in part' : ' saved no') : ''}${pushed ? '' : ' pushed no'}${r.paid && !payByKey ? ` paid by ${r.paid.replace(/ \(.*$/, '')}` : ''}`;
    r.state = 'done';
    saveState();
    await say(r);
  }

  /**
   * `Slots: <machine> <total> free <n>` (aisle/WORKER.md's form, the one sendable.mjs reads), once at the start, and only
   * when the room's newest Slots: line of this machine says another total: posts are kept few.
   */
  async function slotsLine(messages, now) {
    if (slotsSaid) return;
    const p = await project(now);
    const total = Math.min(slots, p.gate.rules?.workers?.value ?? 3);
    let last = null;
    for (const m of messages) {
      for (const line of String(m?.body ?? m?.text ?? '').split(/\r?\n/)) {
        const s = /^\s*Slots:\s+(\S+)\s+(\d+)\b/.exec(line);
        if (s && s[1].toLowerCase() === me) last = Number(s[2]);
      }
    }
    if (last !== total) await post(`Slots: ${me} ${total} free ${Math.max(0, total - runs.filter(active).length)}`);
    slotsSaid = true;
  }

  // -- the tick ------------------------------------------------------------------------------------------------------------

  async function tick() {
    if (busy) return;
    busy = true;
    try {
      const now = clock.now();
      // The first tick adopts what an earlier foreman of this machine left (job cl6b).
      if (!recovered) await recover(now);
      advance(now);
      for (const r of live('done')) if (r.unsaid) await step(r, () => say(r));
      for (const r of live('running', 'killing')) await step(r, async () => { await credits(r, now); await watch(r, now); });
      for (const r of live('pushing')) if (now >= r.nextPushAt) await step(r, () => pushAndPost(r, now));
      let messages = null;
      try { messages = await room.read(); } catch (e) { note(`the room cannot be read (${String(e?.message || e).slice(0, 120)}): nothing new starts; running workers go on`); }
      if (messages) {
        try { await slotsLine(messages, now); } catch (e) { note(`no Slots: line yet: ${String(e?.message || e).slice(0, 160)}`); }
        const lines = tools.job.roomLines(messages);
        for (const r of live('pending')) r.lines = lines;
        // The plugin's room file says up to where it holds the room whole (job cl6b); null: no stretch of it yet.
        const whole = messages.through === undefined ? Infinity : messages.through === null ? -Infinity : messages.through;
        // And from where (job cl6c): a Claim: before its stretch, under CLAIM_HOURS old, would be open and unseen.
        const held = holdBack(messages, now);
        await resolvePending(lines, now, held ? -Infinity : whole);
        if (held) note(held);
        else { try { await claimMore(lines, messages, now); } catch (e) { note(`nothing new claimed: ${String(e?.message || e).slice(0, 160)}`); } }
      }
      saveState();
    } finally { busy = false; }
  }

  /** Waits until every worker this foreman started has exited (an adopted one: its pid gone), or `ms` passes. */
  async function settled(ms = 5000) {
    const waiting = runs.filter((r) => r.state === 'running' || r.state === 'killing');
    const waits = waiting.map((r) => exits.get(r)).filter(Boolean);
    const adopted = waiting.filter((r) => r.adopted);
    const until = Date.now() + ms;
    const polled = adopted.length ? (async () => { while (!adopted.every(gone) && Date.now() < until) await new Promise((d) => setTimeout(d, 200)); })() : null;
    await Promise.race([Promise.all([...waits, ...(polled ? [polled] : [])]), new Promise((d) => setTimeout(d, ms).unref?.())]);
  }

  /** Stops claiming; with kill, ends every running worker by its recorded pid, saves, pushes and posts. */
  async function stop({ kill: killAll = false } = {}) {
    stopping = true;
    if (!killAll) return;
    const now = clock.now();
    // Each asked again when its turn comes: a look that was on may have ended it meanwhile, and its last line would be posted twice.
    for (const r of live('running')) await step(r, async () => { if (r.state === 'running') await kill(r, 'stopped', now); });
    await settled(KILL_GRACE_MS);
    for (const r of live('killing')) await step(r, async () => { if (!gone(r)) await killPid(r, true); });
    await settled(KILL_GRACE_MS);
    for (const r of live('killing')) await step(r, async () => { if (r.state === 'killing' && gone(r)) await end(r, clock.now()); });
  }

  async function dryRun() {
    const now = clock.now();
    const messages = await room.read();
    const held = holdBack(messages, now);
    if (held) { note(held); return []; }
    const lines = tools.job.roomLines(messages);
    return claimMore(lines, messages, now, { dry: true });
  }

  return { tick, settled, stop, dryRun, runs: () => runs, mine: () => mine, state: () => state };
}

// ---- 5. The command ---------------------------------------------------------------------------------------------------

const USAGE = 'node plugins/aisle/scripts/foreman.mjs --machine M [--room FILE] [--outbox FILE] [--slots N] [--owner NAME] [--self] [--hours N] [--repo DIR] [--tools DIR] [--worktrees DIR] [--remote R] [--base B] [--setup "<cmd>"] [--worker "<cmd>"] [--data DIR] [--state DIR] [--project P] [--room-name R] [--tick S] [--pay-by-key] [--dry-run]';

export function readArgs(argv) {
  const out = { machine: '', roomFile: '', outbox: '', slots: 3, owner: '', self: false, hours: null, repo: '', tools: '', worktrees: '', remote: 'origin', base: '', setup: null, worker: '', data: '', state: '', project: '', roomName: '', tick: TICK_SECONDS, dry: false, payByKey: false };
  const VALUE = { '--machine': 'machine', '--room': 'roomFile', '--outbox': 'outbox', '--owner': 'owner', '--repo': 'repo', '--tools': 'tools', '--worktrees': 'worktrees', '--remote': 'remote', '--base': 'base', '--setup': 'setup', '--worker': 'worker', '--data': 'data', '--state': 'state', '--project': 'project', '--room-name': 'roomName' };
  try {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      const next = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return String(argv[++i]); };
      if (a === '--help' || a === '-h') return { help: true };
      if (VALUE[a]) out[VALUE[a]] = next();
      else if (a === '--self') out.self = true;
      else if (a === '--dry-run') out.dry = true;
      else if (a === PAY_BY_KEY) out.payByKey = true;
      else if (a === '--slots') { const v = next(); out.slots = Number(v); if (!/^\d{1,2}$/.test(v) || out.slots < 1) throw new Error(`--slots is a whole number from 1, not "${v.slice(0, 20)}"`); }
      else if (a === '--hours') { const v = next(); out.hours = Number(v); if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(v) || !(out.hours > 0)) throw new Error(`--hours is a number above 0, not "${v.slice(0, 20)}"`); }
      else if (a === '--tick') { const v = next(); out.tick = Number(v); if (!/^\d{1,4}$/.test(v) || out.tick < 1) throw new Error(`--tick is whole seconds from 1, not "${v.slice(0, 20)}"`); }
      else throw new Error(`unknown option ${String(a).slice(0, 40)}`);
    }
  } catch (e) { return { error: e.message }; }
  if (!out.machine) return { error: '--machine M is needed: the name this machine posts in its Claim: lines' };
  if (!MACHINE.test(out.machine)) return { error: `--machine is letters, digits, ".", "_" and "-", at most 32, not "${out.machine.slice(0, 40)}"` };
  if (out.hours !== null && !out.self) return { error: '--hours goes with --self' };
  if (!out.owner && !out.self) return { error: 'name --owner NAME (whose Send: lines start jobs) or --self, or both' };
  return out;
}

function findRepo(from) {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, PLAN_FILE))) return dir;
    const up = dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
}

/**
 * The link the listening chat's hook finds the foreman by (job cl6b): <git common dir>/aisle-foreman/<machine>/link.json,
 * naming the outbox it writes and the room file it reads, its pid, and its folder (`repo`): the hook of a chat in a worktree
 * that listens to another room than that folder passes it over. Kept after it stops, so its last lines still go out.
 */
export function writeLink(dir, { machine, pid, room, outbox, repo }) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `${LINK_FILE}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify({ v: 1, machine, pid, room, outbox, repo, at: new Date().toISOString() }, null, 1)}\n`);
  renameSync(tmp, join(dir, LINK_FILE));
}

/** Whether a process (procInfo) runs foreman.mjs: a word of its command line names that file (job cl6c, round 2). */
export function runsForeman(info) {
  const have = Array.isArray(info?.argv) ? info.argv.map(String) : words(info?.cmd ?? '');
  return have.some((w) => basename(w.replace(/\\/g, '/')).toLowerCase() === 'foreman.mjs');
}

/**
 * One foreman per machine name on this computer: a lock file in the temp folder, aisle-foreman-<machine>.lock, with its
 * pid alone (cl6's form, so a cl6 or cl6b foreman still reads it and refuses), and beside it <lock>.start with its pid
 * and its start time, as procInfo reads them (job cl6c). A live pid holds the lock only while that process started
 * when the start file says (within PROC_SLACK_MS): a dead foreman's pid that the OS gave to another process does not.
 * A live pid with no start file of its own pid (an older foreman's lock, or one still being taken), or whose start
 * cannot be read, holds it as before.
 *
 * Taken so that two foremen started together never both hold it (round 2): the foreman reads its own start first, so
 * nothing is awaited between finding the lock free and taking it; the lock is created only when no file is there
 * ('wx'); a lock found free (no pid, a dead one, a reused one) is removed only while it still says what was judged, and
 * then created again with 'wx'; and LOCK_SETTLE_MS after taking it, the foreman reads it again and lets go if it is
 * not its own (another foreman removed it in the same instant, or an older foreman wrote over it). Only then is its
 * start file written.
 *
 * A live pid whose start reads other than its start file still holds the lock when its command line runs foreman.mjs
 * (round 2): on Linux and WSL2 procInfo's start is btime + ticks, and btime moves when the clock is stepped (WSL2 after
 * the host sleeps, an NTP step), so a running foreman's start can seem to move. Start and command line, as sameProcess.
 */
export async function takeLock(machine, dir = tmpdir(), { procInfo: procOf = procInfo } = {}) {
  const lock = join(dir, `aisle-foreman-${machine.toLowerCase()}.lock`), startFile = `${lock}.start`;
  const held = (pid, why = '') => new Error(`another foreman runs as ${machine} on this computer (pid ${pid}${why ? `: ${why}` : ''}); two under one name would both win one claim`);
  const read = (file) => { try { return readFileSync(file, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; } };
  const pidIn = (text) => Number(String(text ?? '').trim().split(/\s+/)[0]);
  const self = (await procOf(process.pid))?.at;
  const start = new Date(Number.isFinite(self) ? self : Date.now() - process.uptime() * 1000).toISOString();
  for (let tries = 0; tries < 5; tries++) {
    try { writeFileSync(lock, String(process.pid), { flag: 'wx' }); } catch (e) {
      if (e?.code === 'EPERM') { await new Promise((d) => setTimeout(d, 50)); continue; }
      if (e?.code !== 'EEXIST') throw e;
      const text = read(lock);
      if (text === null) continue;
      const pid = pidIn(text);
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && alive(pid)) {
        const [p, t] = String(read(startFile) ?? '').trim().split(/\s+/);
        const at = Number(p) === pid ? Date.parse(t ?? '') : NaN;
        const info = Number.isFinite(at) ? await procOf(pid) : null;
        if (!info || Math.abs(info.at - at) <= PROC_SLACK_MS) throw held(pid);
        if (runsForeman(info)) throw held(pid, 'its start reads other than its start file, but it runs foreman.mjs');
      }
      if (read(lock) === text) { try { unlinkSync(lock); } catch { /* gone, or another took it: tried again */ } }
      continue;
    }
    await new Promise((d) => setTimeout(d, LOCK_SETTLE_MS));
    if (pidIn(read(lock)) !== process.pid) continue;
    writeFileSync(startFile, `${process.pid} ${start}`);
    return () => {
      try { if (pidIn(read(startFile)) === process.pid) unlinkSync(startFile); } catch { /* gone */ }
      try { if (pidIn(read(lock)) === process.pid) unlinkSync(lock); } catch { /* gone */ }
    };
  }
  const now = pidIn(read(lock));
  throw Number.isInteger(now) && now > 0 ? held(now) : new Error(`the foreman lock ${lock} changed while it was taken: start again`);
}

export async function main(argv = process.argv.slice(2), { env = process.env, out = (t) => process.stdout.write(`${t}\n`), err = (t) => process.stderr.write(`${t}\n`), platform = process.platform } = {}) {
  const a = readArgs(argv);
  if (a.help) { out(USAGE); return 0; }
  if (a.error) { err(`foreman: ${a.error}\n${USAGE}`); return 2; }
  let takesOver = '';
  try {
    const repo = a.repo ? resolve(a.repo) : findRepo(process.cwd());
    if (!repo) throw new Error(`no ${PLAN_FILE} here or in any folder above: run it in the project's clone, or give --repo`);
    if (!a.worker && !a.dry) {
      const w = wallProblem(platform === process.platform ? wallFacts({ platform, env }) : { platform });
      if (w) throw new Error(w);
      // Job wk1: a foreman whose workers would be billed by use does not start, unless that was chosen.
      const pays = a.payByKey ? { ok: true } : whoPays({ cwd: repo, ...planEnv(env) });
      // What an earlier foreman left is taken over all the same: refused here, its workers ran on with no cap, no save from
      // outside and no push. Nothing new starts, since every claim asks who pays again (the outside reader of 0.3.43).
      const left = pays.ok ? 0 : leftRuns(a.state ? resolve(a.state) : stateDirOf(repo, a.machine), a.machine);
      if (!pays.ok && !left) throw new Error(pays.problem);
      if (!pays.ok) takesOver = `foreman: ${pays.problem}. An earlier foreman left work that is not over (${left} run${left > 1 ? 's' : ''}): it is taken over, and nothing new starts. A worker of it that still runs may be paid the same way: two stops here end it`;
      if (a.payByKey) out(`foreman: ${PAY_BY_KEY}: workers may be billed by use, by whatever key or provider this computer has set`);
    }
    const tools = await loadTools(a.tools ? resolve(a.tools) : repo);
    const state = a.state ? resolve(a.state) : stateDirOf(repo, a.machine);
    const roomFile = a.roomFile ? resolve(a.roomFile) : join(state, 'room.json');
    const outbox = a.outbox ? resolve(a.outbox) : join(state, 'outbox.jsonl');
    const room = fileRoom({ roomFile, outbox, roomMessages: tools.job.roomMessages, print: out });
    const f = createForeman({ machine: a.machine, repo, room, tools, slots: a.slots, remote: a.remote, base: a.base || null, owner: a.owner, self: a.self, hours: a.hours, setup: a.setup, worker: a.worker || null, data: a.data, state, worktrees: a.worktrees || null, projectName: a.project, roomName: a.roomName, tickSeconds: a.tick, log: (t) => out(`foreman: ${t}`), env, payByKey: a.payByKey });
    if (a.dry) {
      const picked = await f.dryRun();
      out(picked.length ? picked.map((c) => `would claim: ${c.id} (${c.source}${c.chain === 'once' ? ', chain once' : ''})`).join('\n') : 'would claim: none');
      return 0;
    }
    const unlock = await takeLock(a.machine);
    if (takesOver) err(takesOver);
    writeLink(stateDirOf(repo, a.machine), { machine: a.machine.toLowerCase(), pid: process.pid, room: roomFile, outbox, repo });
    let stops = 0, done = false;
    const onSignal = () => { stops++; if (stops === 1) { out('foreman: stopping: nothing new starts; running workers go on to their caps (a second stop ends them)'); f.stop(); } else f.stop({ kill: true }).then(() => { done = true; }); };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    // A look that fails whole (the runs an earlier foreman left cannot be read) is said, and the next one tries again.
    const look = () => f.tick().catch((e) => err(`foreman: ${String(e?.message || e).slice(0, 200)}; the next look tries again`));
    await look();
    while (!done) {
      await new Promise((d) => setTimeout(d, a.tick * 1000));
      await look();
      if (stops && !f.runs().some((r) => ['pending', 'starting', 'running', 'killing', 'ending', 'pushing'].includes(r.state))) done = true;
    }
    unlock();
    return 0;
  } catch (e) {
    err(`foreman: ${e.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main();
